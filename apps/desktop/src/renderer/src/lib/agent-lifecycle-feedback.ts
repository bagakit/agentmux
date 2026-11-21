import type { AgentSessionControl, SessionSnapshot } from '../../../shared/contracts'
import type { AgentMuxRunState } from '@agentmux/core'
import type { DeliveryFailure } from '@agentmux/core/delivery-attempt'
import type { RenderableServiceNotice } from './service-window-notice'

/** Presentation attributes of the source-owned current failure, not another Runtime fact store. */
export type AgentLifecycleFailure =
  | { step: 'launch'; regionId: string; tabId: string; hostId?: string }
  | { step: 'resume'; subject: AgentSessionControl; lastProcessState: AgentMuxRunState; operationId?: string }

export type AgentLifecycleFeedbackOwner = { regionId: string } | { subject: AgentSessionControl }

/** Region identity survives movement; a resume belongs to one exact Session and Run. */
export function lifecycleFeedbackOwnerKey(owner: AgentLifecycleFeedbackOwner): string {
  return JSON.stringify('regionId' in owner ? ['launch', owner.regionId]
    : ['resume', owner.subject.hostId, owner.subject.agentSessionId, owner.subject.run.runId])
}

export function resumeFeedbackConfirmed(failure: AgentLifecycleFailure | undefined, session: SessionSnapshot | undefined): boolean {
  if (failure?.step !== 'resume' || !failure.operationId || session?.kind !== 'agent' ||
      session.control.hostId !== failure.subject.hostId || session.control.agentSessionId !== failure.subject.agentSessionId) return false
  const result = session.continuityOperations?.[failure.operationId] ?? session.continuity
  if (result?.operationId !== failure.operationId || result.agentSessionId !== failure.subject.agentSessionId ||
      result.previousRun.runId !== failure.subject.run.runId || result.action === 'restart') return false
  const runId = session.control.run.runId
  if (result.kind === 'reattachable') {
    return result.previousRun.runId === runId && result.evidence.kind === 'run-running' &&
      (!result.frontendReconnect || Boolean(result.frontendReconnect.frontendId))
  }
  return result.kind === 'resumed' && result.newRun?.runId === runId
}

export function storageCapacityNotice(reason: DeliveryFailure['storageCapacity'], hostId?: string) {
  if (!reason) return
  const host = hostId === 'local' ? 'this machine' : hostId ? `Host ${hostId}` : 'the affected Host'
  return {
    title: reason === 'disk-full' ? 'Disk full' : reason === 'quota' ? 'Storage quota reached' : 'Storage capacity exhausted',
    instruction: reason === 'quota' ? `Free up quota on ${host}.` : `Free up disk space on ${host}.`
  }
}

/** The entry point knows the failed step; the original error never becomes a type guessed from text. */
export function agentLifecycleFailureNotice(failure: AgentLifecycleFailure, message: string, reason?: DeliveryFailure['storageCapacity']): RenderableServiceNotice {
  const storage = storageCapacityNotice(reason, failure.step === 'launch' ? failure.hostId : failure.subject.hostId)
  const step = failure.step === 'launch' ? 'Starting this Agent did not complete' : 'Resuming this Session did not complete'
  return {
    kind: 'indeterminate',
    notice: {
      step: storage ? `${storage.title} · ${step}` : step,
      mode: `${message}\n${failure.step === 'launch'
        ? 'The new Agent’s availability is not confirmed. Your draft and existing workbench are kept.'
        : `The original Run was last observed ${failure.lastProcessState}. Your Session, workbench and draft are kept.${failure.operationId ? `\nRecovery request: ${failure.operationId}` : ''}`}`,
      restore: storage ? `${storage.instruction} Then use the original ${failure.step === 'launch' ? 'creation' : 'recovery'} controls.` : failure.step === 'launch'
        ? 'Review the reported cause, then retry Start agent with your preserved draft. This failure does not stop other Sessions.'
        : 'Review the reported cause, then retry Resume for this same Session. This failure does not stop other Sessions.'
    }
  }
}

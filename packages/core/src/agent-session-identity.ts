import { dequal } from 'dequal'
import { AgentMuxError } from './errors.js'
import { hostedPromptAdmissionSummary } from './hosted-session-summary.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { base64urlnopad } from '@scure/base'
import { agentHasActiveSubagents, subagentScopeMatches } from './agent-subagent-state.js'
import { canonicalHookLifecycleEvent } from './agent-hook-event.js'
import type { AgentHookReceipt, AgentMuxAgentSession, AgentMuxRunRef, AgentMuxStoredAgentSession, AgentNativeSessionHandle } from './types.js'

export function assertMetadataIdentity(agentSessionId: string, session: Pick<AgentMuxStoredAgentSession, 'agentSessionId'>): void {
  if (session.agentSessionId !== agentSessionId) throw new AgentMuxError(
    'The original Session metadata belongs to another identity. Existing Runs are retained.', 'AGENT_SESSION_STORE_READ_UNCONFIRMED')
}

export function sameRun(left: AgentMuxRunRef, right: AgentMuxRunRef): boolean {
  return left.runId === right.runId
}

/** The full locator includes its Provider source, not only the displayed native Session ID. */
export function sameNativeHandle(a: AgentNativeSessionHandle | undefined, b: AgentNativeSessionHandle | undefined): boolean {
  return a === b || a?.kind === 'provider' && b?.kind === 'provider' && a.providerId === b.providerId &&
    a.sessionId === b.sessionId && a.transcriptPath === b.transcriptPath ||
    a?.kind === 'acp' && b?.kind === 'acp' && a.adapterId === b.adapterId && a.sessionId === b.sessionId
}

export function nativeTurnEndScopeMatches(session: Pick<AgentMuxStoredAgentSession, 'providerId' | 'run' | 'nativeHandle' | 'nativeTurnEnds'>): boolean {
  const ends = session.nativeTurnEnds
  return ends !== undefined && sameRun(ends.run, session.run) && ends.providerId === session.providerId &&
    sameNativeHandle(ends.nativeHandle, session.nativeHandle)
}

/** Only a retained exact end can deny this turn; an absent observation never denies a healthy callback. */
export function agentNativeTurnEnd(session: Parameters<typeof nativeTurnEndScopeMatches>[0], nativeTurnId: string | undefined) {
  return nativeTurnId !== undefined && nativeTurnEndScopeMatches(session) && Object.hasOwn(session.nativeTurnEnds!.turns, nativeTurnId)
    ? session.nativeTurnEnds!.turns[nativeTurnId] : undefined
}

/** Only the retained end of the current main turn can qualify as a native interruption. */
export function agentInterruptedNativeTurn(session: Parameters<typeof agentNativeTurnEnd>[0] & Pick<AgentMuxStoredAgentSession, 'semanticStatus'>) {
  const status = session.semanticStatus
  if (status?.state !== 'running' || status.source !== 'native-transcript') return undefined
  const end = agentNativeTurnEnd(session, status.nativeTurnId)
  return end?.endReason === 'interrupted' ? end : undefined
}

export function nativeInteractionEndScopeMatches(session: Pick<AgentMuxStoredAgentSession, 'providerId' | 'run' | 'nativeHandle' | 'nativeInteractionEnds'>): boolean {
  const ends = session.nativeInteractionEnds
  return ends !== undefined && sameRun(ends.run, session.run) && ends.providerId === session.providerId &&
    sameNativeHandle(ends.nativeHandle, session.nativeHandle)
}

export function agentNativeInteractionEnd(session: Parameters<typeof nativeInteractionEndScopeMatches>[0],
  kind: 'permission' | 'question', nativeToolCallId: string | undefined) {
  const key = JSON.stringify([kind, nativeToolCallId])
  return nativeToolCallId !== undefined && nativeInteractionEndScopeMatches(session) && Object.hasOwn(session.nativeInteractionEnds!.calls, key)
    ? session.nativeInteractionEnds!.calls[key] : undefined
}

export function cloneSession(session: AgentMuxStoredAgentSession): AgentMuxAgentSession {
  const { nativeCreationKeys: _privateCreationKeys, initialInput: _initialInput, nativeActor: _nativeActor, continuityExecutors: _executors, executorInvocation: _invocation, nativeChildCheckpoint: _nativeChildCheckpoint, nativeTurnEnds: _nativeTurnEnds, nativeStatusPosition: _nativeStatusPosition, nativeInteractionEnds: _nativeInteractionEnds, recoveryActivity: _recoveryActivity, recoveryInformation: _recoveryInformation, interactionOperations: _interactionOperations, managedHooks: _managedHooks, hookBindingId: _bindingId, hookToken: _token, capabilityHash: _capabilityHash, activityCommit: _activityCommit, futurePromptIntents: _retainedBodies, ...publicSession } = session
  const admission = publicSession.promptCompletionAdmission
  const initialKey = session.creation?.initialInputKey ?? _initialInput?.key
  if (admission && initialKey && dequal(admission.inputKey, initialKey)) {
    publicSession.promptCompletionAdmission = hostedPromptAdmissionSummary(admission)
  }
  return structuredClone(publicSession)
}

/** Identity of a completed turn, scoped to its exact Run. */
export function agentTurnCompletionIdentity(session: Pick<AgentMuxAgentSession, 'run' | 'semanticStatus' | 'currentActivity' | 'nativeSubagents' | 'nativeHandle' | 'providerId'>): string | undefined {
  if (subagentScopeMatches(session.nativeSubagents, session) && (session.nativeSubagents.unconfirmed || agentHasActiveSubagents(session.nativeSubagents))) return undefined
  if (session.currentActivity && (session.currentActivity.state !== 'idle' ||
      session.currentActivity.nativeTurnId !== session.semanticStatus?.nativeTurnId)) return undefined
  return session.semanticStatus?.state === 'done'
    ? JSON.stringify([session.run.runId, session.semanticStatus.observedAt]) : undefined
}

/** Only the unique semantic resume of this Run owns its initial input position. */
export function restoredInputOrigin(session: Pick<AgentMuxAgentSession,
  'agentSessionId' | 'run' | 'nativePromptPredecessor' | 'continuityOperations'
>) {
  const predecessor = session.nativePromptPredecessor
  if (!predecessor || !sameRun(predecessor.run, session.run)) return
  const matches = Object.values(session.continuityOperations ?? {}).filter(operation =>
    operation.agentSessionId === session.agentSessionId && operation.kind === 'resumed' &&
    operation.newRun?.runId === session.run.runId && operation.previousRun?.runId === predecessor.previousRun.runId)
  if (matches.length !== 1) return
  const operation = matches[0]!, inputByte = operation.resumedInputBoundary?.initialInputByte
  if (inputByte === undefined) return
  return { predecessor, operationId: operation.operationId, inputByte }
}

/** Native end retained independently of later diagnostic receipts or physical screen readiness. */
export function agentTurnEndEvidence(session: Pick<AgentMuxAgentSession,
  'agentSessionId' | 'providerId' | 'run' | 'hookReceipt' | 'semanticStatus' | 'terminalPromptReadiness'
>): Pick<AgentHookReceipt, 'id' | 'run' | 'observedAt'> | undefined {
  const readiness = session.terminalPromptReadiness
  if (readiness?.source !== 'native-stop' || !sameRun(readiness.run, session.run)) return undefined
  const receipt = session.hookReceipt
  const matchingReceipt = receipt?.id === readiness.id &&
    canonicalHookLifecycleEvent(receipt.eventName, receipt.lifecycleEvent) === 'turn-end' &&
    receipt.agentSessionId === session.agentSessionId && receipt.providerId === session.providerId &&
    sameRun(receipt.run, session.run) ? receipt : undefined
  const observedAt = readiness.observedAt ?? matchingReceipt?.observedAt
  if (observedAt === undefined ||
    (session.semanticStatus !== undefined && session.semanticStatus.observedAt > observedAt)) return undefined
  return { id: readiness.id, run: { ...readiness.run }, observedAt }
}

/** One manual prompt may consume a native end without asserting successful completion. */
export function agentTurnEndBoundary(session: Parameters<typeof agentTurnEndEvidence>[0]): ReturnType<typeof agentTurnEndEvidence> {
  return session.terminalPromptReadiness?.consumedBySubmissionId === undefined
    ? agentTurnEndEvidence(session) : undefined
}

export const nativeCreationOwners = Symbol('native-creation-owners')

export function agentLifecycleOperationIdentity(kind: 'create' | 'resume' | 'stop' | 'reopen' | 'restart', agentSessionId: string, requestedOperationId: string): string {
  return base64urlnopad.encode(sha256(new TextEncoder().encode(JSON.stringify(['agentmux-agent-lifecycle-v1', kind, agentSessionId, requestedOperationId]))))
}

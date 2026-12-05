import type { AgentMuxAgentSession } from '@agentmux/core'
import { nativeActivitySourceConflicted, nativeTargetSourceUnconfirmed } from '@agentmux/core/agent-status'

/** Exact Core facts. Projection never discovers or adopts a native source. */
export type AgentNativeSourceFacts = Pick<AgentMuxAgentSession,
  'nativeHandle' | 'nativeHandlePersistence' | 'nativeBinding' | 'observedNativeHandle' | 'nativeSourceObservation' | 'nativeConfirmation' | 'nativeMemberActivity'>

/** Select the native fields without copying. The caller owns isolation before publication. */
export function pickNativeSourceFacts(source: AgentNativeSourceFacts): AgentNativeSourceFacts {
  return {
    ...(source.nativeHandle ? { nativeHandle: source.nativeHandle } : {}),
    ...(source.nativeBinding ? { nativeBinding: source.nativeBinding } : {}),
    ...(source.nativeHandlePersistence ? { nativeHandlePersistence: source.nativeHandlePersistence } : {}),
    ...(source.observedNativeHandle ? { observedNativeHandle: source.observedNativeHandle } : {}),
    ...(source.nativeSourceObservation ? { nativeSourceObservation: source.nativeSourceObservation } : {}),
    ...(source.nativeMemberActivity ? { nativeMemberActivity: source.nativeMemberActivity } : {}),
    ...(source.nativeConfirmation ? { nativeConfirmation: source.nativeConfirmation } : {})
  }
}

export function projectNativeSourceFacts(source: AgentNativeSourceFacts): AgentNativeSourceFacts {
  const facts = pickNativeSourceFacts(source)
  return Object.keys(facts).length ? structuredClone(facts) : facts
}

/** Identity of readable native content, independent of confirmation operation or basis. */
export function nativeSourceKey(source: AgentNativeSourceFacts): string {
  const handle = source.nativeHandle
  return JSON.stringify([handle?.kind, handle?.kind === 'provider' ? handle.providerId : handle?.adapterId,
    handle?.sessionId, handle?.kind === 'provider' ? handle.transcriptPath : undefined])
}

/** Authority epoch, including A → B → A; a new operation never inherits old authority. */
export function nativeBindingKey(source: AgentNativeSourceFacts): string {
  return JSON.stringify([nativeSourceKey(source), source.nativeConfirmation?.operationId])
}

type NativeSnapshot = Pick<AgentNativeSourceFacts, 'nativeHandle' | 'nativeBinding' | 'nativeSourceObservation'> &
  { control: { run: AgentMuxAgentSession['run'] } }

/** Only the binding and Run participate in attribution. Keep snapshot payloads out of this adapter. */
function nativeScope({ control, nativeHandle, nativeBinding, nativeSourceObservation }: NativeSnapshot) {
  return { run: control.run, ...(nativeHandle && { nativeHandle }), ...(nativeBinding && { nativeBinding }),
    ...(nativeSourceObservation && { nativeSourceObservation }) }
}

export function nativeSourceUnconfirmed(session: NativeSnapshot): boolean {
  return !!session.nativeSourceObservation && nativeTargetSourceUnconfirmed(nativeScope(session))
}

export function nativeActivityConflicted(session: NativeSnapshot): boolean {
  return !!session.nativeSourceObservation && nativeActivitySourceConflicted(nativeScope(session))
}

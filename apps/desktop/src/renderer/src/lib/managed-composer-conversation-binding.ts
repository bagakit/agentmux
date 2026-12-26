import type { AgentPromptInputBinding } from '@agentmux/core'
import { hasCurrentNativeMainBinding, nativeTargetSourceUnconfirmed } from '@agentmux/core/agent-status'
import type { SessionSnapshot } from '../../../shared/contracts'

/** Terminal commands must keep their CLI semantics. A text queue cannot discard images. */
export function supportsNativeComposerMessage(session: Pick<Extract<SessionSnapshot, { kind: 'agent' }>, 'capabilities'>,
  body: string | undefined, hasImages: boolean): boolean {
  const text = body?.trimStart()
  return !text?.startsWith('/') && !text?.startsWith('!') &&
    (!hasImages || session.capabilities.nativeConversationInput?.images === true)
}

/** Keep ordinary managed messages on the Session's conversation. Core chooses the carrier. */
export function managedComposerConversationBinding(session: Pick<Extract<SessionSnapshot, { kind: 'agent' }>,
  'control' | 'providerId' | 'nativeHandle' | 'nativeBinding' | 'nativeSourceObservation' | 'observedNativeHandle' | 'terminalFrontend' | 'capabilities' | 'inputEpoch'>,
  body?: string, hasImages = false): Extract<AgentPromptInputBinding, { admissionIntent: unknown }> | undefined {
  const frontend = session.terminalFrontend, handle = session.nativeHandle
  if (!session.capabilities.nativeConversationInput?.managedRuns || !supportsNativeComposerMessage(session, body, hasImages) || !frontend ||
      frontend.run.runId !== session.control.run.runId || handle?.kind !== 'provider' || handle.providerId !== session.providerId) return
  const { initialization } = frontend
  if (frontend.state !== 'starting' && !(frontend.backendState === 'running' && (body === undefined || body.trimStart() || hasImages))) return
  if (initialization) {
    if (initialization.phase !== 'ready' || initialization.native.state !== 'confirmed' || initialization.native.sessionId !== handle.sessionId) return
  } else {
    // Some running managed backends expose their frontend without a bootstrap packet.
    const source = { ...session, agentSessionId: session.control.agentSessionId, run: session.control.run }
    if (frontend.backendState !== 'running' || session.observedNativeHandle || nativeTargetSourceUnconfirmed(source) || !hasCurrentNativeMainBinding(source)) return
  }
  return { expectedRun: { ...session.control.run }, ...(session.inputEpoch === undefined ? {} : { inputEpoch: session.inputEpoch }),
    admissionIntent: { kind: 'session-conversation' } }
}

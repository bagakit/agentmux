import type { AgentPromptInputBinding } from '@agentmux/core'
import { hasCurrentNativeMainBinding, nativeTargetSourceUnconfirmed } from '@agentmux/core/agent-status'
import type { SessionSnapshot } from '../../../shared/contracts'

/** Keep ordinary managed messages on the Session's conversation. Core chooses the carrier. */
export function managedComposerConversationBinding(session: Pick<Extract<SessionSnapshot, { kind: 'agent' }>,
  'control' | 'providerId' | 'nativeHandle' | 'nativeBinding' | 'nativeSourceObservation' | 'observedNativeHandle' | 'terminalFrontend' | 'capabilities' | 'inputEpoch'>,
  body?: string, hasImages = false): Extract<AgentPromptInputBinding, { admissionIntent: unknown }> | undefined {
  const frontend = session.terminalFrontend, handle = session.nativeHandle
  const capability = session.capabilities.nativeConversationInput
  const text = body?.trimStart()
  const command = text?.startsWith('/') || text?.startsWith('!')
  if (capability?.managedRuns !== true || hasImages && capability.images !== true || command || !frontend ||
      frontend.run.runId !== session.control.run.runId || handle?.kind !== 'provider' || handle.providerId !== session.providerId) return
  const { initialization } = frontend
  if (frontend.state !== 'starting' && !(frontend.backendState === 'running' && (body === undefined || text || hasImages))) return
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

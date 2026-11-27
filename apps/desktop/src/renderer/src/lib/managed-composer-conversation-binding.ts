import type { AgentPromptInputBinding } from '@agentmux/core'
import type { SessionSnapshot } from '../../../shared/contracts'

/** Keep ordinary managed messages on the Session's conversation. Core chooses the carrier. */
export function managedComposerConversationBinding(session: Pick<Extract<SessionSnapshot, { kind: 'agent' }>,
  'control' | 'providerId' | 'nativeHandle' | 'terminalFrontend' | 'capabilities' | 'inputEpoch'>,
  body?: string, hasImages = false): Extract<AgentPromptInputBinding, { admissionIntent: unknown }> | undefined {
  const frontend = session.terminalFrontend, native = frontend?.initialization?.native, handle = session.nativeHandle
  const capability = session.capabilities.nativeConversationInput
  const text = body?.trimStart()
  const command = text?.startsWith('/') || text?.startsWith('!')
  const managed = frontend?.state === 'starting' ||
    frontend?.state === 'attached' && frontend.backendState === 'running' && Boolean(text || hasImages)
  if (capability?.managedRuns !== true || hasImages && capability.images !== true || command || !frontend || !managed ||
      frontend.run.runId !== session.control.run.runId || frontend.initialization?.phase !== 'ready' ||
      native?.state !== 'confirmed' || handle?.kind !== 'provider' || handle.providerId !== session.providerId ||
      handle.sessionId !== native.sessionId) return
  return { expectedRun: { ...session.control.run }, ...(session.inputEpoch === undefined ? {} : { inputEpoch: session.inputEpoch }),
    admissionIntent: { kind: 'session-conversation' } }
}

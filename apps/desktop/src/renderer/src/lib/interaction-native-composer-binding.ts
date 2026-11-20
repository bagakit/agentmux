import type { AgentPromptInputBinding } from '@agentmux/core'
import type { SessionSnapshot } from '../../../shared/contracts'

/** A fresh conversation message may use the supported interaction queue. Core verifies the carrier. */
export function interactionNativeComposerBinding(session: Pick<Extract<SessionSnapshot, { kind: 'agent' }>,
  'control' | 'providerId' | 'nativeHandle' | 'capabilities' | 'pendingInteraction' | 'processState' | 'inputEpoch'>): Extract<AgentPromptInputBinding, { admissionIntent: unknown }> | undefined {
  const handle = session.nativeHandle
  if (!session.pendingInteraction || session.processState !== 'running' ||
      session.capabilities.nativeConversationInput?.interactionQueue !== true ||
      handle?.kind !== 'provider' || handle.providerId !== session.providerId) return
  return { expectedRun: { ...session.control.run }, ...(session.inputEpoch === undefined ? {} : { inputEpoch: session.inputEpoch }),
    admissionIntent: { kind: 'session-conversation' } }
}

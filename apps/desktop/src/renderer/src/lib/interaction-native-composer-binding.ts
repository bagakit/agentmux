import type { AgentPromptInputBinding } from '@agentmux/core'
import type { SessionSnapshot } from '../../../shared/contracts'
import { managedComposerConversationBinding, supportsNativeComposerMessage } from './managed-composer-conversation-binding'

/** An explicitly selected conversation message may use the supported interaction queue. Core verifies the carrier. */
export function interactionNativeComposerBinding(session: Pick<Extract<SessionSnapshot, { kind: 'agent' }>,
  'pendingInteraction' | 'processState'> & Parameters<typeof managedComposerConversationBinding>[0],
  body?: string, hasImages = false): Extract<AgentPromptInputBinding, { admissionIntent: unknown }> | undefined {
  if (!session.pendingInteraction || session.processState !== 'running') return
  const queue = session.capabilities.nativeConversationInput?.interactionQueue
  if (queue === 'managed') return managedComposerConversationBinding(session, body, hasImages)
  const handle = session.nativeHandle
  if (queue !== true || !supportsNativeComposerMessage(session, body, hasImages) ||
      handle?.kind !== 'provider' || handle.providerId !== session.providerId) return
  return { expectedRun: { ...session.control.run }, ...(session.inputEpoch === undefined ? {} : { inputEpoch: session.inputEpoch }),
    admissionIntent: { kind: 'session-conversation' } }
}

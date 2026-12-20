import { startDeliveryAttempt, type ClientDeliveryDiagnostics } from '@agentmux/client-ui/delivery-diagnostics'
import type { MobileConversationClient } from './mobile-conversation-client'

export function mobileDiagnosticOwner(client: MobileConversationClient | null): string | null {
  const identity = client?.runtimeOwnerIdentity?.()
  return identity ? `runtime:${identity.runtimeId}` : null
}

export function syncMobileDeliveryDiagnostics(diagnostics: ClientDeliveryDiagnostics, client: MobileConversationClient | null) {
  if (!client?.forwardRpc || client.questionOnlyInteractions) return
  const identity = client.runtimeOwnerIdentity?.()
  if (!identity) return
  const { runtimeId, ownerInstanceId } = identity
  void diagnostics.sync(`runtime:${runtimeId}`, record => client.forwardRpc!(
    'message.delivery.report', { hostId: 'local', record }, {}, { runtimeId, ownerInstanceId })).catch(() => {})
}

type QuestionStage = `question.sync.${'preflight' | 'rejected' | 'unknown'}` |
  `question.async.${'preflight' | 'retain' | 'dispatch' | 'receipt'}`

/** Only operation coordinates and a fixed stage may leave the answer path. */
export function recordQuestionFailure(diagnostics: ClientDeliveryDiagnostics, client: MobileConversationClient | null,
  stage: QuestionStage, facts: { startedAt: number; runtimeId: string | null | undefined; agentSessionId: string;
    hostId: string; expectedRun: { runId: string }; operationId: string | null }) {
  const { startedAt, runtimeId, agentSessionId, hostId, expectedRun, operationId } = facts
  const owner = runtimeId && !client?.questionOnlyInteractions ? `runtime:${runtimeId}` : null
  void Promise.resolve().then(async () => {
    const seed = startDeliveryAttempt({ agentSessionId, hostId, expectedRun, operationId })
    await diagnostics.failed({ ...seed, startedAt }, { message: 'Question delivery was not confirmed.' }, stage, owner)
    if (owner && mobileDiagnosticOwner(client) === owner) syncMobileDeliveryDiagnostics(diagnostics, client)
  }).catch(() => { /* Diagnostic failures cannot settle or retry the answer. */ })
}

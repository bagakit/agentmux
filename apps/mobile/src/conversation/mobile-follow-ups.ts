import type { AgentMuxAgentSession } from '@agentmux/core'
import { currentAgentSemanticStatus, nativeTargetSourceUnconfirmed, type AgentObservation } from '@agentmux/core/agent-status'
import type { FollowUpTarget } from '@agentmux/client-ui/components/ComposerFollowUps'

/** A suggestion is a reversible edit to the selected draft. Core qualifies the original native tail. */
export function mobileFollowUpTarget(session: AgentMuxAgentSession, activity: AgentObservation | null): FollowUpTarget | undefined {
  const handle = session.nativeHandle
  if (handle?.kind !== 'provider' || handle.providerId !== session.providerId || session.pendingInteraction ||
    activity?.process !== 'running' || activity.mainSession?.semantic === 'active' || activity.mainSession?.semantic === 'awaiting-input' ||
    (session.nativeSourceObservation?.state !== 'unknown' && nativeTargetSourceUnconfirmed(session))) return
  const status = currentAgentSemanticStatus(session.semanticStatus, session)
  const settled = status?.state === 'done'
  if (!settled && (status?.state !== 'working' && status?.state !== 'running' ||
      status.source === 'acp' || status.source === 'native-rpc' || activity.semantic === 'active')) return
  return { hostId: 'local', agentSessionId: session.agentSessionId, runId: session.run.runId, settled,
    nativeSource: { providerId: handle.providerId, nativeSessionId: handle.sessionId },
    turnId: activity.mainSession?.nativeTurnId ?? status?.nativeTurnId }
}

import { api } from './api'
import { clientIncidentDispatcher, createClientIncidentRecorder } from './client-incident-recorder'
import type { ComposerInputReading } from './use-composer-input-history'

import { composerFollowUpReading as readFollowUps, type FollowUpTarget } from '@agentmux/client-ui/components/ComposerFollowUps'
export { followUpInsertion, type ComposerFollowUpSource } from '@agentmux/client-ui/components/ComposerFollowUps'

export function composerFollowUpReading(target: FollowUpTarget, original?: ComposerInputReading) {
  const { agentSessionId, runId } = target
  const reference = original?.reference ?? { hostId: target.hostId, agentSessionId }
  const diagnostics = createClientIncidentRecorder({
    hostId: reference.hostId, agentSessionId, runId, regionId: () => null, read: () => ({}), send: report => clientIncidentDispatcher().send(report)
  })
  return readFollowUps(target, {
    reference,
    readHistory: (options, signal) => original ? original.readHistory(options, signal) : api.sessions.readHistory(reference, options, { signal }),
    conversation: original?.conversation ?? { reference, port: api.conversation },
    onFailure: error => diagnostics.capture('follow-up-read-failed', 'follow-up-read', error)
  })
}

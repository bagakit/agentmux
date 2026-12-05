import type { RuntimeEvent, SessionHistoryReference } from '../../src/shared/contracts'
import { useAppStore } from '../../src/renderer/src/store'

export function publishRecordDeletion(listeners: ReadonlySet<(event: RuntimeEvent) => void>, reference: SessionHistoryReference) {
  const fact: RuntimeEvent = { type: 'core', hostId: reference.hostId,
    event: { type: 'agent-session-record-deleted', agentSessionId: reference.agentSessionId, retiredAt: 1,
      recordDeletion: { operationId: 'original-delete', retirementRevision: 'a'.repeat(64), deletedAt: 2, phase: 'complete' } } }
  useAppStore.getState().applyEvent(fact)
  for (const listener of [...listeners]) listener(fact)
}

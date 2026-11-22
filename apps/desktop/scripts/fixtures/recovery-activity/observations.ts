import type { RecoveryActivityEvent, RecoveryActivitySnapshot } from '@agentmux/core/agent-session-recovery'

export const recoveryNames = {
  'conversation-docs': 'Documentation update',
  'conversation-runtime': 'Runtime investigation',
  'conversation-release': 'Release checklist',
  'conversation-tests': 'Test infrastructure',
}
export function recoveryObservations(observedAt = Date.now()): RecoveryActivitySnapshot {
  const coveredFrom = observedAt - 120_000
  const queues = {
    observation: { waiting: 4, inFlight: 1, capacity: 3, nextCheckAt: observedAt + 8000 },
    start: { waiting: 2, inFlight: 0, capacity: 2, nextCheckAt: observedAt + 5000 },
  }
  const dependency = { runtime: JSON.stringify(['runtime', 'local']), provider: JSON.stringify(['provider', 'local', 'codex']),
    executor: JSON.stringify(['executor', 'local', 'codex', 'release', 'fixture']) }
  const events: RecoveryActivityEvent[] = []
  const queue = (sec: number, id: keyof typeof recoveryNames, lane: 'observation' | 'start', stage: 'queued' | 'began' | 'released',
    group: keyof typeof dependency, waiting: number, inFlight: number, waitedMs?: number) =>
    events.push({ kind: 'queue', sequence: events.length + 1, at: coveredFrom + sec * 1000, agentSessionId: id, operationId: 'recovery-' + id,
      lane, stage, dependency: dependency[group], sample: { ...queues[lane], waiting, inFlight },
      ...(waitedMs === undefined ? {} : { waitedMs }) })
  const receipt = (sec: number, id: keyof typeof recoveryNames, status: 'pending' | 'resumed' | 'reattachable') =>
    events.push({ kind: 'receipt', sequence: events.length + 1, at: coveredFrom + sec * 1000, agentSessionId: id, operationId: 'recovery-' + id,
      attemptOperationId: 'recovery-' + id, previousRunId: 'run-existing-' + id, status,
      action: 'start', reason: status === 'pending' ? 'operation-unconfirmed' : 'recent-activity',
      ...(status === 'pending' ? { supervisionReason: 'original-operation-unconfirmed' } : {}), phase: status === 'pending' ? 'paused' : 'observing',
      attemptCount: 1, attemptLimit: 4, contextConfirmed: status === 'resumed', hasError: false,
      ...(status === 'resumed' ? { newRunId: 'run-recovered-' + id, process: 'running' as const } : {}) })

  queue(2, 'conversation-docs', 'observation', 'queued', 'runtime', 2, 0)
  queue(9, 'conversation-release', 'observation', 'queued', 'provider', 5, 0)
  queue(18, 'conversation-docs', 'observation', 'began', 'runtime', 4, 1, 16_000)
  queue(21, 'conversation-docs', 'observation', 'released', 'runtime', 4, 0)
  receipt(22, 'conversation-docs', 'reattachable')
  queue(30, 'conversation-tests', 'observation', 'queued', 'provider', 6, 0)
  queue(41, 'conversation-release', 'observation', 'began', 'provider', 5, 1, 32_000)
  queue(48, 'conversation-release', 'start', 'queued', 'executor', 2, 0)
  queue(52, 'conversation-release', 'observation', 'released', 'provider', 5, 0)
  queue(68, 'conversation-release', 'start', 'began', 'executor', 1, 1, 20_000)
  receipt(75, 'conversation-release', 'resumed')
  queue(76, 'conversation-release', 'start', 'released', 'executor', 1, 0)
  queue(84, 'conversation-tests', 'observation', 'began', 'provider', 4, 1, 54_000)
  queue(88, 'conversation-runtime', 'start', 'queued', 'runtime', 3, 0)
  queue(91, 'conversation-runtime', 'start', 'began', 'runtime', 2, 1, 3000)
  receipt(105, 'conversation-runtime', 'pending')
  queue(108, 'conversation-runtime', 'start', 'released', 'runtime', 2, 0)
  return { hostId: 'local', startedAt: coveredFrom, coveredFrom, observedAt, truncated: false, queues, events }
}


export function reviewedRecoveryObservations(): RecoveryActivitySnapshot {
  const activity = recoveryObservations()
  const events = activity.events.map((event): RecoveryActivityEvent => {
    if (event.kind !== 'receipt') return event
    if (event.status === 'reattachable') return { ...event, phase: 'settled', supervisionReason: 'frontend-backend-ended', process: 'exited' }
    if (event.status === 'resumed') return { ...event, phase: 'observing', supervisionReason: 'runtime-unverified',
      contextConfirmed: false, hasError: true, nextActionAt: activity.observedAt + 20_000 }
    return { ...event, action: 'frontend', phase: 'cancelled', supervisionReason: 'explicit-control' }
  })
  events.push({ kind: 'continuation', sequence: events.length + 1, at: activity.observedAt - 1000,
    agentSessionId: 'conversation-release', operationId: 'recovery-conversation-release', attemptOperationId: 'earlier-attempt',
    runId: 'earlier-release-run', phase: 'accepted' })
  return { ...activity, events }
}

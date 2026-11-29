import {
  AgentMuxFileAgentSessionStore,
  connectLocalAgentMux
} from '@agentmux/core'

let claimedStopOperation = null
class ObserveStopRecovery extends AgentMuxFileAgentSessionStore {
  async claimStaleLifecycles(...args) {
    const reservations = await super.claimStaleLifecycles(...args)
    const stop = reservations.find((reservation) => reservation.kind === 'stop')
    if (stop) claimedStopOperation = stop.stopOperation
    return reservations
  }
}

const client = await connectLocalAgentMux({ store: new ObserveStopRecovery() })
try {
  const runId = claimedStopOperation?.runId ?? null
  const recoveredRun = runId === null
    ? null
    : (await client.listRuns()).find((run) => run.runId === runId) ?? null
  process.stdout.write(`${JSON.stringify({
    phase: 'recovered',
    operation: claimedStopOperation,
    agentSessions: client.agentSessions(),
    recoveredRun
  })}\n`)
} finally {
  await client.dispose()
}

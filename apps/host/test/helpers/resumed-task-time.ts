import type { AgentMuxClient } from '../../../../packages/core/src/client.js'
import type { AgentMuxAgentSessionRegistry } from '../../../../packages/core/src/agent-session-registry.js'
import type { AgentMuxRunRef, AgentStatus } from '../../../../packages/core/src/types.js'

export async function resumeAfterDelivery(client: AgentMuxClient, agentSessionId: string, source: 'ambiguous' | 'unknown') {
  const owner = client as unknown as {
    registry: AgentMuxAgentSessionRegistry
    persistSemanticStatus(id: string, run: AgentMuxRunRef, status: AgentStatus): Promise<unknown>
  }
  const original = owner.registry.get(agentSessionId)
  const completed = Date.now() - 1000
  const record = (run: AgentMuxRunRef, state: 'working' | 'done', observedAt: number) =>
    owner.persistSemanticStatus(agentSessionId, run, { state, source: 'native-hook', observedAt })
  await record(original.run, 'done', completed)
  const timeline = await client.sessionTimeline(agentSessionId)
  const previous = await owner.registry.update(agentSessionId, original.run, session => ({
    ...session, updatedAt: completed + 1,
    nativeSourceObservation: { state: source, run: original.run, observedAt: completed + 1, reason: 'Source observation' }
  }))
  const reservation = await owner.registry.reserveExisting('resume', agentSessionId, original.run, 'resume-original')
  let run = { runId: 'resumed' }
  await owner.registry.commitLifecycle(reservation, { ...original, run, retiredRuns: [original.run],
    activityCommit: previous.activityCommit!, updatedAt: completed + 2 })
  const resumeAgain = async () => {
    const current = owner.registry.get(agentSessionId)
    const reservation = await owner.registry.reserveExisting('resume', agentSessionId, run, 'resume-again')
    run = { runId: 'resumed-again' }
    await owner.registry.commitLifecycle(reservation, { ...original, run, retiredRuns: [...current.retiredRuns, current.run],
      activityCommit: current.activityCommit!, updatedAt: current.updatedAt + 1 })
  }
  const reopen = async () => {
    const stop = await owner.registry.reserveExisting('stop', agentSessionId, run, 'stop-original',
      { daemonInstance: 'fixture-runtime', operationKey: 'stop-original', runId: run.runId })
    await owner.registry.commitLifecycle(stop, null)
    const retired = owner.registry.retiredAgentSession(agentSessionId, run)!
    const reservation = await owner.registry.reserveReopen(agentSessionId, retired.observedAt, 'reopen-original', 'continue-original')
    await owner.registry.commitLifecycle(reservation, { ...original, run: { runId: 'reopened' }, retiredRuns: [run],
      reopenedFrom: { run, source: 'user', observedAt: retired.observedAt }, activityCommit: retired.activityCommit!,
      updatedAt: retired.observedAt + 1 })
  }
  return { completed, timeline, reopen, resumeAgain, advance: (state: 'working' | 'done', at: number) => record(run, state, at) }
}

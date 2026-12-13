import type { ContinuousProgressLoop } from '@agentmux/core'
import type { ReadSharing } from '../src/automation-catalog.js'
import { createAutomationPort } from '../src/automation-workspace.js'
import { ContinuousProgressLoopManager } from '../src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'

export function arrangement(loopId: string, patch: Partial<ContinuousProgressLoop> = {}): ContinuousProgressLoop {
  return { loopId, agentSessionId: 'original-' + loopId, targetAgentId: 'agent-' + loopId, providerId: 'provider',
    hostId: 'local', workspacePath: ['', 'workspace', 'fixture'].join('/'), intervalMs: 60000, prompt: 'Reminder\nprivate body',
    creationOperationId: 'create-' + loopId, futureIntentId: 'intent-' + loopId, revision: 1, everyMs: 60000, nextCheckAt: 60100, status: 'active', ...patch }
}

/** Real writer and original mutation owner. No connected client or delivery endpoint. */
export async function workspaceFixture(root: string, records: ContinuousProgressLoop[], readSharing?: ReadSharing) {
  const store = ContinuousProgressLoopStore.forUserData(root)
  if (records.length) await store.save(records)
  let time = 100
  const now = () => time
  const probes: string[] = []
  const progress = new ContinuousProgressLoopManager(store, async loop => {
    probes.push(loop.loopId)
    throw new Error('No real delivery endpoint')
  }, now, async loop => {
    probes.push(loop.loopId)
    throw new Error('No real observation endpoint')
  })
  const agents = new Map((await store.load()).map(loop => [loop.agentSessionId, loop.targetAgentId]))
  progress.setAutomationAgentOwner({
    async readScope(target) {
      const agentId = agents.get(target.agentSessionId)
      if (agentId) return { agentId, target }
    },
    async readIdentity() { throw new Error('No live identity lookup') },
    async resolve() { throw new Error('No live execution') }
  })
  await progress.start()
  const automation = createAutomationPort({ progress, store, now, ...(readSharing && { readSharing }) })
  return { progress, store, automation, agents, probes, advance: (ms: number) => { time += ms }, stop: () => progress.stop() }
}

// @vitest-environment happy-dom
import { control, owningBridge } from './helpers/first-execution-ipc-bridge'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AgentMuxClient, AgentMuxFileAgentSessionStore, type AgentMuxAgentStopRecord } from '@agentmux/core'
import { DEFAULT_CONFIG } from '../src/main/config-store'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { isolateCoreFixtureEnvironment } from './helpers/isolate-core-environment'

it('Desktop inspects the exact retired Run without a creation record or a new Stop', async () => {
  const root = await mkdtemp(fixturePath('tmp/amux-stop-inspection-'))
  try {
    isolateCoreFixtureEnvironment(root)
    const { agentSessionId, hostId, run } = control
    const stop: AgentMuxAgentStopRecord = { operationId: 'original-stop', lifecycleOperationId: 'original-lifecycle',
      runtime: { observed: 'exited', stop: 'not-required' }, stages: [] }
    const path = join(root, 'agent-sessions.json')
    await writeFile(path, JSON.stringify({ version: 5, sessions: [], reservations: [], retiredRuns: [run],
      retiredAgentSessions: [{ agentSessionId, hostId, run, source: 'user', observedAt: 42, stop }] }))
    const store = new AgentMuxFileAgentSessionStore(path), client = new AgentMuxClient({ store })
    const connect = vi.spyOn(client, 'connectRuntime').mockRejectedValue(new Error('Inspection cannot connect Runtime'))
    const dispatch = vi.spyOn(client, 'stopAgent').mockRejectedValue(new Error('Inspection cannot dispatch Stop'))
    const inspect = vi.spyOn(client, 'inspectAgentStop')
    const desktop = await owningBridge({ client, store, config: structuredClone(DEFAULT_CONFIG) })
    try {
      vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false)
      const { api } = await import('../src/renderer/src/lib/api')
      await expect(client.inspectAgentCreation(agentSessionId)).rejects.toMatchObject({ code: 'AGENT_CREATION_UNKNOWN' })
      const identity = { agentSessionId, expectedRun: run }
      const result = await api.sessions.inspectStop(control)
      expect(result).toMatchObject({ ...identity, phase: 'retired', retiredAt: 42, canRetry: false })
      expect(result).not.toHaveProperty('operationIdMatched')
      expect(inspect.mock.calls).toStrictEqual([[identity]])
      await expect(api.sessions.inspectStop(control, stop.operationId)).resolves.toMatchObject({ phase: 'retired', operationIdMatched: true })
      await expect(api.sessions.inspectStop({ ...control, run: { runId: 'different-run' } })).resolves.toMatchObject({ phase: 'unconfirmed' })
      expect(connect).not.toHaveBeenCalled()
      expect(dispatch).not.toHaveBeenCalled()
    } finally { await desktop.dispose() }
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await rm(root, { recursive: true, force: true })
  }
})

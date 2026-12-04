import { expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import type { AgentMuxAgentSessionRegistry } from '../src/agent-session-registry.js'
import { AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import type { AgentMuxStoredAgentSession } from '../src/types.js'
import { fixturePath } from './helpers/fixture-values.js'

function session(id: string, history: number, hostId = 'local'): AgentMuxStoredAgentSession {
  return { kind: 'agent', agentSessionId: id, providerId: 'codex', executorId: 'controlled', hostId,
    workspacePath: fixturePath('inventory'), run: { runId: 'run-' + id },
    retiredRuns: Array.from({ length: history }, (_, i) => ({ runId: id + '-prior-' + i })),
    hookBindingId: 'private-binding', hookToken: 'private-hook', createdAt: 1, updatedAt: 1 }
}

async function inventory(count: number, history: number) {
  const store = new AgentMuxMemoryAgentSessionStore(), client = new AgentMuxClient({ store, providers: [] })
  const { registry } = client as unknown as { registry: AgentMuxAgentSessionRegistry }
  // A sibling has removed these bindings from durable metadata since this owner loaded them.
  const stale = Array.from({ length: count }, (_, i) => session('stale-' + i, history))
  for (const value of stale) await store.compareAndSwap(null, value)
  await registry.load('local')
  for (const value of stale) await store.compareAndSwap(value, null)
  const canonical = session('covered', 1), local = session('local-start', 2), remote = session('remote-start', 3, 'other')
  const covered = { ...session('covered', 4), run: { runId: 'superseded-run' } }
  await store.compareAndSwap(null, canonical)
  for (const value of [local, covered, remote]) registry.rememberStartedCreation({ ...value, creation: {
    createOperationId: 'start-' + value.agentSessionId, intentDigest: 'a'.repeat(64), initialPrompt: 'not-requested', persistence: 'unconfirmed'
  } })
  const list = vi.fn(async () => [canonical.run, local.run, covered.run, remote.run, local.retiredRuns[0]!].map(run => ({
    ...run, state: { type: 'running' }, workspacePath: local.workspacePath, pid: 1, cols: 80, rows: 24,
    latestOutputBytes: 0, firstAvailableByte: 0, acceptedInputBytes: 0
  })))
  Object.assign(client, { kernel: { isConnected: () => true, list, disconnect() {} }, connected: true })
  // Count visits to the registry's original history, independent of Store reads and copies of public results.
  const reads = { stale: 0, covered: 0, local: 0, remote: 0, private: 0 }
  for (const value of [...stale, covered, local, remote]) {
    const retained = registry.get(value.agentSessionId)
    const bucket = value === local ? 'local' : value === remote ? 'remote' : value === covered ? 'covered' : 'stale'
    retained.retiredRuns = retained.retiredRuns.map(run => ({ get runId() { reads[bucket]++; return run.runId } }))
    retained.executorInvocation = { get original() { reads.private++; return 'private-invocation' } }
  }
  return { client, registry, list, reads, local }
}

it.each([[8, 48], [24, 384]])('durable inventory reads only the two missing starts with %i stale Sessions × %i prior Runs', async (count, history) => {
  const { client, registry, list, reads, local } = await inventory(count, history)
  try {
    const sessions = await client.readAgentSessions()
    expect(sessions.map(s => [s.hostId, s.agentSessionId, s.run.runId, s.creation?.persistence, s.retiredRuns.length])).toEqual([
      ['local', 'covered', 'run-covered', undefined, 1],
      ['local', 'local-start', 'run-local-start', 'unconfirmed', 2],
      ['other', 'remote-start', 'run-remote-start', 'unconfirmed', 3]
    ])
    expect(list).not.toHaveBeenCalled()
    expect(reads).toEqual({ stale: 0, covered: 0, local: 2, remote: 3, private: 0 })
    const started = sessions[1]!
    expect(started).not.toHaveProperty('executorInvocation'); expect(started).not.toHaveProperty('hookToken')
    started.retiredRuns[0]!.runId = 'consumer-edit'
    expect(registry.get(local.agentSessionId).retiredRuns).toEqual(local.retiredRuns)
  } finally { await client.dispose() }
})

it.each([[8, 48], [24, 384]])('runtime projection reads only the missing local start with %i stale Sessions × %i prior Runs', async (count, history) => {
  const { client, list, reads, local } = await inventory(count, history)
  try {
    const { subjects } = await client.runtimeProjection()
    expect(subjects.map(s => [s.kind, s.run.runId, s.run.agentSessionId])).toEqual([
      ['agent', 'run-covered', 'covered'], ['agent', 'run-local-start', 'local-start'],
      ['terminal', 'superseded-run', null], ['terminal', 'run-remote-start', null]
    ])
    expect(subjects[1]).toMatchObject({ agentSession: { retiredRuns: local.retiredRuns, creation: { persistence: 'unconfirmed' } } })
    expect(list).toHaveBeenCalledOnce()
    expect(reads).toEqual({ stale: 0, covered: 0, local: 2, remote: 0, private: 0 })
  } finally { await client.dispose() }
})

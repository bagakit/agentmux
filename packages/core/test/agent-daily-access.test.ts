import { expect, it, vi } from 'vitest'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const local = { transport: 'unix', principal: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') } } as const
const denied = { code: 'CONTROL_PERMISSION_DENIED' }
const mine = { scope: { kind: 'agent', id: 'owner' }, view: 'all' } as const

it('observes only the original local Session’s recovery, digest and arrangements without control rights', async ({ onTestFinished }) => {
  const f = await rpcOwnerFixture(['managed', 'peer'])
  const actor = { ...local, caller: f.credentials }
  const sample = { waiting: 0, inFlight: 0, capacity: 1, nextCheckAt: null }
  const events = ['managed', 'peer'].map((agentSessionId, i) => ({
    kind: 'queue', lane: 'start', stage: 'queued', dependency: 'run', at: 2, sequence: i + 1,
    operationId: 'op-' + agentSessionId, agentSessionId, sample
  }))
  let current = 'managed'
  const client = Object.assign(f.client, {
    readAgentIdentityForSession: async () => ({ agentId: 'owner', currentSessionId: current, currentTarget: { hostId: 'local', agentSessionId: current } }),
    readRecoveryActivity: () => ({ hostId: 'local', startedAt: 1, observedAt: 5, coveredFrom: 1,
      truncated: false, queues: { observation: sample, start: sample }, events })
  })
  const row = { ref: { kind: 'schedule', hostId: 'local', scheduleId: 'r1' },
    target: { kind: 'agent', id: 'owner', label: 'Local writer' }, title: 'Read results', ruleLabel: 'Daily', origin: 'manual',
    basis: 'rev1', state: 'active', actions: ['pause'], nextEligibleAt: 120_000 }
  const page = { asOf: 1, rows: [row], coverage: [{ source: 'time', state: 'complete' }] }
  const call = vi.fn(async () => structuredClone(page))
  const inspect = vi.fn(async () => ({ revision: 'r1' }))
  const rpc = new AgentMuxRpcService({
    coreClients: () => [{ hostId: 'local', client: client as never }],
    storageRecoveryExports: { inspect } as never,
    storageRecovery: { status: () => ({ state: 'idle', pending: false, lastGeneration: null, issue: 'private-directory' }) } as never,
    automation: { call: call as never }
  })
  onTestFinished(async () => { await rpc.dispose(); await f.close() })
  for (const transport of ['http', 'relay'] as const)
    await expect(rpc.call('storage.source.inspect', {}, { ...actor, transport })).rejects.toMatchObject(denied)
  expect(inspect).not.toHaveBeenCalled()
  for (const key of ['browser.agentAutomation', 'browser.agentScreenshots', 'humanContext.agentPage.capture'])
    await expect(rpc.call('settings.set', { key, value: 'true' }, actor)).rejects.toMatchObject(denied)
  expect(await rpc.call('storage.source.inspect', {}, actor)).toEqual({ revision: 'r1' })
  await expect(rpc.call('storage.backup.list', {}, actor)).rejects.toMatchObject(denied)
  expect((await rpc.call('storage.recovery.status', {}, actor)).status).toEqual({
    scope: 'summary', state: 'idle', pending: false, lastGeneration: null, issue: 'Review storage recovery as the local user.'
  })
  expect((await rpc.call('storage.recovery.status', {}, local)).status.issue).toBe('private-directory')
  expect((await rpc.call('agent.recovery.activity', { hostId: 'local' }, actor)).events).toEqual([events[0]])
  expect((await rpc.call('agent.recovery.activity', { hostId: 'local' }, local)).events).toEqual(events)
  await expect(rpc.call('automation.list', { ...mine, scope: { kind: 'agent', id: 'other' } }, actor)).rejects.toMatchObject(denied)
  await expect(rpc.call('automation.list', { ...mine, scope: { kind: 'authorized' } }, actor)).rejects.toMatchObject(denied)
  expect(call).not.toHaveBeenCalled()
  expect((await rpc.call('automation.list', mine, actor)).rows).toEqual([{ ...row, actions: [] }])
  call.mockImplementationOnce(async () => { current = 'peer'; return page })
  await expect(rpc.call('automation.list', mine, actor)).rejects.toMatchObject(denied)
})

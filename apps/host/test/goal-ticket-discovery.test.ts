import { afterEach, expect, it, vi } from 'vitest'
import type { GoalPlanDiscovery } from '@agentmux/core/goal-delegation'
import { crossHostOwner, type CrossHostCleanup } from './helpers/goal-cross-host-fixture.js'

type Host = Awaited<ReturnType<typeof crossHostOwner>>
const cleanup: CrossHostCleanup = []
afterEach(async () => {
  for (const release of cleanup.splice(0).reverse()) await release()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const workers = ['worker', 'contender']
const asAgent = (host: Host, agentSessionId: string) => ({ credentials: { agentSessionId, capability: host.original.capability } })

async function openTicket(host: Host, supervisor: string) {
  const { goal } = await host.rpc.call('goal.create', {
    title: 'Check ' + supervisor, status: 'in_progress', risk: 'low', confirmation: 'user',
    sessionIds: ['observer'], assigneeSessionIds: [supervisor, ...workers], supervisorSessionId: supervisor,
    operationId: 'create-' + supervisor,
  })
  const goalId = goal.id
  await host.rpc.call('goal.update', { goalId, patch: { alignment: {
    summary: 'Check the original file', criteria: [{ id: 'file', text: 'A report exists' }], openQuestions: [],
  } } })
  const published = await host.rpc.call('goal.plan.revise', { goalId, revision: {
    operationId: 'publish-' + supervisor, expectedRevision: 0, alignmentRevision: 1,
    nodes: [{ id: 'check', title: 'Check the file', outcome: 'A report', check: 'Read the report',
      criterionIds: ['file'], dependsOn: [], executor: null }],
  } })
  const nodeId = published.plan!.nodes[0]!.id
  const opened = await host.rpc.call('goal.plan.assignment', {
    goalId, nodeId, expectedRevision: 1, operationId: 'open-' + supervisor, assignment: { kind: 'open' },
  })
  const claimToken = opened.planState!.nodes[0]!.claimToken!
  expect(claimToken).toEqual(expect.any(String))
  return { goalId, nodeId, claimToken }
}

function source(discovery: GoalPlanDiscovery, hostId: string) {
  const entry = discovery.sources.find(item => item.hostId === hostId)
  if (!entry || !('result' in entry)) throw Error('Expected active Tickets at ' + hostId + ', received ' + JSON.stringify(entry))
  return entry.result
}

it('discovers authorized Tickets independently and reconciles a racing claim at the original Host', async () => {
  const a = await crossHostOwner(cleanup, 'worker-a', ['supervisor-a', ...workers, 'observer'])
  const b = await crossHostOwner(cleanup, 'owner-b', ['supervisor-b'])
  const connect = () => b.routes([{ hostId: 'work-device', client: a.reader }])
  const primary = { hostId: 'B', client: b.reader }
  a.routes([primary])
  connect()
  const local = await openTicket(a, 'supervisor-a')
  const remote = await openTicket(b, 'supervisor-b')
  const worker = asAgent(a, 'worker')
  const observer = asAgent(a, 'observer')
  const incoming = vi.spyOn(b.rpc, 'call')
  const discover = (agent = worker) => a.rpc.call('goal.plan.discover', { view: 'claimable' }, agent)
  const localActive = await a.rpc.call('goal.plan.active', { view: 'claimable' }, worker)
  expect(localActive.goals).toMatchObject([{ goalId: local.goalId, nodes: [{ nodeId: local.nodeId, claimToken: local.claimToken }] }])

  b.routes([])
  const partial = await discover()
  expect(source(partial, 'local')).toEqual(localActive)
  expect(partial.sources).toContainEqual({ hostId: 'B', issue: { code: 'CONTROL_UNAVAILABLE', message: expect.any(String) } })
  connect()
  // The native CLI must still decode healthy sources when another carrier has no usable diagnostic.
  for (const reason of ['   ', 'invalid\0detail']) {
    const broken = vi.spyOn(b.reader, 'agentCreationAuthority').mockRejectedValueOnce(new Error(reason))
    try {
      const response = await a.call('worker', ['goal', 'plan', 'discover'])
      expect(source(response, 'local')).toEqual(localActive)
      expect(response.sources).toContainEqual({
        hostId: 'B', issue: { code: 'CONTROL_UNAVAILABLE', message: expect.stringMatching(/\S/u) },
      })
    } finally { broken.mockRestore() }
  }
  // A return route with the expected Runtime but a different public key is not a valid source.
  const key = vi.spyOn(a.reader, 'agentCreationAuthority')
    .mockResolvedValueOnce({ ...await b.reader.agentCreationAuthority(), runtimeId: a.identity.runtimeId })
  try {
    expect((await discover()).sources).toContainEqual({
      hostId: 'B', issue: { code: 'CONTROL_PERMISSION_DENIED', message: expect.any(String) },
    })
  } finally { key.mockRestore() }
  const found = await a.call('worker', ['goal', 'plan', 'discover'])
  expect(found).toEqual(await discover())
  expect(found.view).toBe('claimable')
  expect(found.sources).toHaveLength(2)
  const signedReads = () => incoming.mock.calls.filter(([method]) => method === 'goal.plan.peer').length
  const before = signedReads()
  a.routes([primary, ...Array.from({ length: 256 }, (_, index) => ({ ...primary, hostId: 'alias-' + index }))])
  expect(await discover()).toEqual(found)
  expect(signedReads() - before).toBe(1)
  // Two independently obtained connections can also resolve to the same store.
  a.routes([primary, { hostId: 'B-alias', client: new Proxy(b.reader, {}) }])
  expect(await discover()).toEqual(found)
  a.routes([primary])
  expect(source(found, 'local')).toEqual(localActive)
  const { owner, goals } = source(found, 'B')
  expect(owner.runtimeId).toBe(b.identity.runtimeId)
  expect(goals).toMatchObject([{ goalId: remote.goalId, nodes: [{ nodeId: remote.nodeId, claimToken: remote.claimToken }] }])
  expect(source(await discover(observer), 'B').goals).toEqual([])
  expect(source(await a.rpc.call('goal.plan.discover', { view: 'manage' }, worker), 'B').goals).toEqual([])

  const managed = await b.rpc.call('goal.plan.active', { view: 'manage' })
  expect(managed.goals).toMatchObject([{ goalId: remote.goalId, nodes: [{ nodeId: remote.nodeId }] }])
  expect(managed.goals[0]!.nodes[0]).not.toHaveProperty('claimToken')
  expect(source(await a.rpc.call('goal.plan.discover', { view: 'manage' }), 'B')).toEqual(managed)
  expect(await a.call(null, ['goal', 'plan', 'active', '--host', 'B', '--view', 'manage'])).toEqual(managed)
  const target = { hostId: 'B', expectedOwner: owner, goalId: remote.goalId }
  const flags = ['--host', 'B', '--runtime', owner.runtimeId, '--namespace', owner.namespace, '--goal', remote.goalId]
  const read = await a.call(null, ['goal', 'plan', ...flags])
  expect(read.plan).toEqual((await b.rpc.call('goal.plan', { goalId: remote.goalId })).plan)
  expect(read.plan.nodes[0].executor).toBeNull()
  await expect(a.rpc.call('goal.plan', target, worker)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(a.rpc.call('goal.plan', { ...target, expectedOwner: { ...owner, namespace: owner.namespace + '-other' } }))
    .rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })

  const claim = { ...remote, hostId: 'B', expectedOwner: owner, operationId: 'unauthorized' }
  await expect(a.rpc.call('goal.plan.claim', claim)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(a.rpc.call('goal.plan.claim', claim, observer)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(a.rpc.call('goal.plan.claim', { ...claim, expectedOwner: localActive.owner }, worker))
    .rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  b.routes([])
  await expect(a.rpc.call('goal.plan.claim', claim, worker)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  connect()

  // Both authenticated claimants see the same token. Only one signed assignment may win.
  expect(source(await discover(asAgent(a, 'contender')), 'B').goals).toEqual(goals)
  const results = await Promise.allSettled(workers.map(id => a.rpc.call('goal.plan.claim',
    { ...claim, operationId: 'claim-' + id }, asAgent(a, id))))
  expect(results.map(item => item.status).sort()).toEqual(['fulfilled', 'rejected'])
  expect(results.find(item => item.status === 'rejected')).toMatchObject({ reason: { code: 'INVALID_INPUT' } })
  const winner = workers[results.findIndex(item => item.status === 'fulfilled')]!
  const operationId = 'claim-' + winner
  const saved = (await b.rpc.call('goal.plan', { goalId: remote.goalId })).plan!
  expect(saved.nodes[0]!.executor).toEqual({ hostId: 'work-device', agentSessionId: winner })
  expect(saved.history.filter(item => item.claim)).toMatchObject([{
    operationId, author: { kind: 'agent', id: winner, hostId: 'work-device', runtimeId: a.identity.runtimeId },
    claim: { token: remote.claimToken },
  }])
  const loser = workers.find(id => id !== winner)!
  await expect(a.rpc.call('goal.plan.claim', { ...claim, operationId }, asAgent(a, loser)))
    .rejects.toMatchObject({ code: 'INVALID_INPUT' })
  const replay = await a.call(winner, ['goal', 'plan', 'claim', ...flags, '--node', remote.nodeId,
    '--claim-token', remote.claimToken, '--operation-id', operationId])
  expect(replay.plan).toEqual(saved)
  expect((await b.rpc.call('goal.plan', { goalId: remote.goalId })).plan).toEqual(saved)
  const after = await discover()
  expect(source(after, 'B').goals).toEqual([])
  expect(source(after, 'local')).toEqual(localActive)

  const peers = incoming.mock.calls.filter(([method]) => method === 'goal.plan.peer')
  expect(peers.map(([, params]) => params)).toEqual(expect.arrayContaining([
    expect.objectContaining({ request: expect.objectContaining({ method: 'goal.plan.active' }) }),
    expect.objectContaining({ request: expect.objectContaining({ method: 'goal.plan.claim' }) }),
  ]))
  for (const [, , options] of peers) expect(options?.credentials).toBeUndefined()
  expect(JSON.stringify(incoming.mock.calls)).not.toContain(a.original.capability)
  expect(a.native.stop).not.toHaveBeenCalled()
  expect(b.native.stop).not.toHaveBeenCalled()
})

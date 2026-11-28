import { afterEach, expect, it, vi } from 'vitest'
import { connectAgentMuxRpc, connectHostedAgentMux, connectSshAgentMux } from '@agentmux/core'
import { sshRouteFixture } from '../../../packages/core/test/helpers/ssh-route-fixture.js'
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

async function alias(host: Host, hostId: string) {
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: host.socketPath } })
  cleanup.push(() => rpc.dispose())
  const client = await connectHostedAgentMux({ rpc, expectedRuntimeId: host.identity.runtimeId,
    forwardRpc: (method, params, context) => rpc.call(method, params, {
      ...(context?.signal ? { signal: context.signal } : {}), ...(context?.runtimeFence ? { runtimeFence: context.runtimeFence } : {}),
    }) })
  cleanup.push(() => client.dispose())
  return { hostId, client }
}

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
  const original = { hostId: 'work-device', client: a.reader }
  const connect = () => b.routes([original])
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
  const forwardAlias = await alias(b, 'B-alias')
  const reverseAlias = await alias(a, 'work-alias')
  const sign = vi.spyOn(a.client(), 'attestGoalPlanCall')
  const readAlias = vi.spyOn(forwardAlias.client as Required<Pick<Host['reader'], 'forwardRpc'>>, 'forwardRpc')
  const checkAlias = vi.spyOn(reverseAlias.client, 'agentCreationAuthority')
  const retainedSession = vi.spyOn(reverseAlias.client, 'agentSession')
  a.routes([primary, forwardAlias])
  b.routes([original, reverseAlias, ...Array.from({ length: 256 }, (_, i) => ({ ...reverseAlias, hostId: 'return-' + i }))])
  expect(await discover()).toEqual(found)
  expect(sign).toHaveBeenCalledTimes(1)
  expect(checkAlias).toHaveBeenCalledTimes(1)
  expect(retainedSession).toHaveBeenCalledTimes(1)
  expect(readAlias).not.toHaveBeenCalled()
  expect(signedReads() - before).toBe(2)
  // An unavailable read carrier is reported, while the healthy equivalent
  // carrier uses the same request proof and supplies the original result.
  const noReply = vi.spyOn(b.reader as Required<Pick<Host['reader'], 'forwardRpc'>>, 'forwardRpc')
    .mockRejectedValueOnce(Error('missing active read receipt'))
  try {
    const alternate = await discover()
    expect(source(alternate, 'B-alias')).toEqual(source(found, 'B'))
    expect(alternate.sources).toContainEqual({ hostId: 'B', issue: { code: 'CONTROL_UNAVAILABLE', message: 'missing active read receipt' } })
    expect(sign).toHaveBeenCalledTimes(2)
  } finally { noReply.mockRestore() }
  // A distinct instance cannot inherit the original return binding.
  const other = vi.spyOn(reverseAlias.client, 'runtimeOwnerIdentity').mockReturnValue({ ...a.identity, ownerInstanceId: 'other-instance' })
  try {
    expect((await discover()).sources).toContainEqual({ hostId: 'B', issue: { code: 'CONTROL_UNAVAILABLE', message: expect.any(String) } })
  } finally { other.mockRestore() }
  // Even when an equivalent route is readable, the selected write cannot move.
  readAlias.mockClear()
  a.routes([forwardAlias])
  await expect(a.rpc.call('goal.plan.claim', { ...remote, hostId: 'B', expectedOwner: source(found, 'B').owner,
    operationId: 'absent-primary' }, worker)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(readAlias).not.toHaveBeenCalled()
  a.routes([primary])
  connect()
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
  b.routes([original, reverseAlias])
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
  b.routes([reverseAlias, original])
  const replay = await a.call(winner, ['goal', 'plan', 'claim', ...flags, '--node', remote.nodeId,
    '--claim-token', remote.claimToken, '--operation-id', operationId])
  expect(replay.plan).toEqual(saved)
  // The saved alias must independently match the signed origin. A second
  // connection with a good key cannot vouch for the original alias.
  const mismatch = vi.spyOn(a.reader, 'agentCreationAuthority')
    .mockResolvedValueOnce({ ...await b.reader.agentCreationAuthority(), runtimeId: a.identity.runtimeId })
  try {
    await expect(a.rpc.call('goal.plan.claim', { ...claim, operationId }, asAgent(a, winner)))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' })
  } finally { mismatch.mockRestore() }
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

it('enumerates cold handles without requiring them for local work and isolates stalled source observations', async () => {
  const ready = vi.fn(async () => {})
  const a = await crossHostOwner(cleanup, 'discover-a', ['supervisor-a', ...workers, 'observer'], ready)
  const b = await crossHostOwner(cleanup, 'connected-b', ['supervisor-b'])
  const c = await crossHostOwner(cleanup, 'stalled-c', ['supervisor-c'])
  b.routes([{ hostId: 'work-device', client: a.reader }])
  const remote = await openTicket(b, 'supervisor-b')
  const local = await openTicket(a, 'supervisor-a')
  const worker = asAgent(a, 'worker')
  const before = ready.mock.calls.length
  const localOnly = await a.rpc.call('goal.plan.active', { view: 'claimable' }, worker)
  expect(localOnly.goals.map(goal => goal.goalId)).toEqual([local.goalId])
  expect(ready.mock.calls).toHaveLength(before)
  ready.mockImplementationOnce(async () => {
    a.routes([{ hostId: 'stalled', client: c.reader }, { hostId: 'owner', client: b.reader }])
  })
  let pending: AbortSignal | undefined
  const blocked = vi.spyOn(c.reader as Required<Pick<Host['reader'], 'forwardRpc'>>, 'forwardRpc').mockImplementationOnce(async (_method, _params, context) => {
    pending = context?.signal
    return new Promise<never>(() => {})
  })
  const result: GoalPlanDiscovery = await a.call('worker', ['goal', 'plan', 'discover'])
  expect(source(result, 'local')).toEqual(localOnly)
  expect(source(result, 'owner').goals.map(goal => goal.goalId)).toEqual([remote.goalId])
  expect(result.sources).toContainEqual({ hostId: 'stalled', issue: { code: 'CONTROL_TIMEOUT', message: expect.any(String) } })
  expect(pending?.aborted).toBe(true)
  expect(blocked).toHaveBeenCalledTimes(1)
  blocked.mockRestore()
  const cancelled = new AbortController()
  let signerRead: AbortSignal | undefined
  const signer = vi.spyOn(c.reader, 'agentCreationAuthority').mockImplementationOnce(async read => {
    signerRead = read?.signal
    return new Promise<never>(() => {})
  })
  const read = a.rpc.call('goal.plan.discover', { view: 'claimable' }, { ...worker, signal: cancelled.signal })
  await vi.waitFor(() => expect(signerRead).toBeDefined())
  cancelled.abort()
  await expect(read).rejects.toMatchObject({ code: 'CONTROL_CANCELLED' })
  await vi.waitFor(() => expect(signerRead?.aborted).toBe(true))
  signer.mockRestore()
  c.routes([{ hostId: 'work-device', client: a.reader }])
  const recovered = await openTicket(c, 'supervisor-c')
  ready.mockRejectedValueOnce(Error('unreadable configuration'))
  const partial: GoalPlanDiscovery = await a.call('worker', ['goal', 'plan', 'discover'])
  expect(partial.configurationIssue).toEqual({ code: 'CONTROL_UNAVAILABLE', message: 'unreadable configuration' })
  expect(source(partial, 'local')).toEqual(localOnly)
  expect(source(partial, 'stalled').owner.runtimeId).toBe(c.identity.runtimeId)
  expect(source(partial, 'stalled').goals.map(goal => goal.goalId)).toEqual([recovered.goalId])
  expect(source(partial, 'owner').goals).toEqual(source(result, 'owner').goals)
  expect((await a.rpc.call('goal.plan.discover', { view: 'claimable' }, worker)).configurationIssue).toBeUndefined()
  for (const host of [a, b, c]) expect(host.native.stop).not.toHaveBeenCalled()
})

it.skipIf(process.env.AGENTMUX_REAL_SSH_ROUTE_E2E !== '1')('discovers and claims over private bidirectional loopback SSH', async () => {
  const a = await crossHostOwner(cleanup, 'ssh-a', ['supervisor-a', ...workers, 'observer'])
  const b = await crossHostOwner(cleanup, 'ssh-b', ['supervisor-b'])
  const ssh = await sshRouteFixture()
  cleanup.push(ssh.cleanup)
  vi.stubEnv('PATH', ssh.root + ':' + process.env.PATH)
  const route = async (host: Host, hostId: string) => {
    const target = { ...await ssh.route(), hostId, remoteSocketPath: host.socketPath }
    const client = await connectSshAgentMux({ expectedRuntimeId: host.identity.runtimeId, target })
    cleanup.push(() => client.dispose())
    return { hostId, client }
  }
  const forward = await route(b, 'owner'), back = await route(a, 'worker-host')
  const second = await route(b, 'owner-alias'), returnAlias = await route(a, 'worker-alias')
  a.routes([forward, second])
  b.routes([back])
  const remote = await openTicket(b, 'supervisor-b')
  b.routes([back, returnAlias])
  const sign = vi.spyOn(a.client(), 'attestGoalPlanCall')
  const found = await a.call('worker', ['goal', 'plan', 'discover'])
  const { owner, goals } = source(found, 'owner')
  expect(goals).toMatchObject([{ goalId: remote.goalId, nodes: [{ nodeId: remote.nodeId, claimToken: remote.claimToken }] }])
  expect(sign).toHaveBeenCalledTimes(1)
  expect(found.sources).toHaveLength(2)
  const args = ['goal', 'plan', 'claim', '--host', 'owner', '--runtime', owner.runtimeId, '--namespace', owner.namespace,
    '--goal', remote.goalId, '--node', remote.nodeId, '--claim-token', remote.claimToken, '--operation-id', 'claim-over-ssh']
  const first = await a.call('worker', args)
  expect(first.plan.nodes[0].executor).toEqual({ agentSessionId: 'worker', hostId: 'worker-host' })
  b.routes([returnAlias, back])
  expect((await a.call('worker', args)).plan).toEqual(first.plan)
  expect((await ssh.channelPids()).length).toBeGreaterThanOrEqual(4)
  expect(a.native.stop).not.toHaveBeenCalled()
  expect(b.native.stop).not.toHaveBeenCalled()
})

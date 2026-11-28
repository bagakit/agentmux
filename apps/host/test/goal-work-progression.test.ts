import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DemandStore } from '@agentmux/demand'
import { AgentMuxControlServer } from '@agentmux/core'
import { parseGoalDelegationRpcResult } from '@agentmux/core/goal-delegation'
import { crossHostOwner, trust, type CrossHostCleanup } from './helpers/goal-cross-host-fixture.js'

const cleanup: CrossHostCleanup = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function work(remote?: Awaited<ReturnType<typeof crossHostOwner>>, slow: string[] = []) {
  const people = ['supervisor', ...slow, 'draft', 'free']
  const host = await crossHostOwner(cleanup, 'progress', remote ? ['supervisor', 'free'] : [...people, 'unrelated'])
  if (remote) {
    host.routes([{ hostId: 'other', client: remote.reader }])
    remote.routes([{ hostId: 'owner', client: host.reader }])
    await trust(host, remote)
    await trust(remote, host)
  }
  const credentials = (agentSessionId: string) => ({ credentials: { agentSessionId, capability: host.original.capability } })
  const supervisor = credentials('supervisor')
  const { goal } = await host.rpc.call('goal.create', { title: 'Deliver checked artifacts', status: 'in_progress',
    assigneeSessionIds: people, supervisorSessionId: 'supervisor', risk: 'low', confirmation: 'user', operationId: 'progress-goal' })
  const goalId = goal.id
  await host.rpc.call('goal.update', { goalId, patch: { alignment: { summary: 'Original artifacts',
    criteria: [{ id: 'proof', text: 'Artifact is independently readable' }], openQuestions: [] } } })
  await host.call(null, ['goal', 'confirm', '--goal', goalId, '--revision', '1'])
  const published = await host.rpc.call('goal.plan.revise', { goalId, revision: {
    operationId: 'publish', expectedRevision: 0, alignmentRevision: 1,
    nodes: ['bound', 'independent', 'other'].map(id => ({ id, title: id, outcome: 'Deliver ' + id, dependsOn: [],
      check: 'cat artifact.txt', criterionIds: ['proof'], executor: id === 'bound' ? { hostId: remote ? 'other' : 'local', agentSessionId: 'draft' } : null }))
  } }, supervisor)
  const plan = published.plan!
  const { continuation } = await host.call(null, ['goal', 'start', '--goal', goalId, '--session', 'supervisor',
    '--continue-ms', '600000', '--alignment-revision', '1', '--operation-id', 'workflow-continuation'])
  expect(continuation.status).toBe('active')
  const workflowLoopId = continuation.loopId as string
  const inbox = await host.rpc.call('goal.delegations', { goalId }, supervisor)
  expect(inbox.dispatches?.some(row => 'loopId' in row && row.loopId === workflowLoopId && row.prompt?.includes('amux goal plan dispatch'))).toBe(true)
  for (const id of people.slice(1)) {
    const source = id === 'draft' && remote ? remote : host
    const previous = (await source.original.store.readMetadata(id))!, at = Date.now()
    await source.original.store.compareAndSwapMetadata(previous, { ...previous, updatedAt: at, semanticStatus: {
      state: 'done', source: 'native-hook', observedAt: at, stateEnteredAt: at, nativeTurnId: id + '-turn' } })
    await (source.client() as unknown as typeof host.original.inner).registry.load('local')
  }
  const reads: string[] = []
  const occupied = new Set(['draft'])
  const desktop = new AgentMuxControlServer({ socketPath: join((remote ?? host).original.root, 'absent-desktop.sock'), coreClients: () => [],
    callOriginalCore: (_hostId, method, params, context) => (remote ?? host).reader.forwardRpc!(method, params, context),
    execute: async request => {
      if (request.operation !== 'message.pending.ls') throw Error('Only exact input observation is available.')
      reads.push(request.agentSessionId)
      return { operation: request.operation, agentSessionId: request.agentSessionId, messages: [],
        occupation: { runId: request.closeoutRunId!, state: occupied.has(request.agentSessionId) ? 'draft' : 'clear' } }
    } })
  await desktop.start(); cleanup.push(() => desktop.stop())
  const input = (index: number) => ({ goalId, workflowLoopId, expectedRevision: plan.revision,
    nodeId: plan.nodes[index]!.id, operationId: 'dispatch-' + index })
  const send = (request: ReturnType<typeof input>, as = supervisor) => host.rpc.call('goal.plan.dispatch', request, as)
  return { host, supervisor, input, reads, occupied, send, credentials, continuation }
}

it('respects a draft, routes independent work and reads the same original receipt after retry and pause', async () => {
  const { host, supervisor, input, reads, occupied, send, credentials, continuation } = await work()
  const bound = input(0), independent = input(1)
  const { goalId, nodeId, expectedRevision, workflowLoopId, operationId } = independent
  await expect(send(bound, credentials('free'))).rejects.toThrow(/Supervisor/)
  await expect(send({ ...bound, expectedRevision: expectedRevision + 1 })).rejects.toThrow(/revision/)
  expect(reads).toEqual([])
  await expect(send(bound)).rejects.toThrow(/draft, queue/)
  expect(reads).toEqual(['draft'])
  const result = await host.call('supervisor', ['goal', 'plan', 'dispatch', '--goal', goalId, '--node', nodeId, '--revision',
    String(expectedRevision), '--loop', workflowLoopId, '--operation-id', operationId])
  expect(result.delegations).toHaveLength(1)
  const attempt = result.delegations[0]
  expect(attempt).toMatchObject({ planNodeId: nodeId, operationId, workflowLoopId, workerAgentSessionId: 'free',
    workerRunId: 'run-free', linkedAt: expect.any(Number), text: expect.stringContaining('cat artifact.txt') })
  const source = await host.rpc.call('message.read', { hostId: 'local', messageId: attempt.sourceMessageId }, credentials('free'))
  expect(source.message?.envelope.body).toBe(attempt.text)
  expect(reads).not.toContain('unrelated')
  expect(() => parseGoalDelegationRpcResult('goal.plan.dispatch', result, { ...independent, expectedRevision: expectedRevision + 1 })).toThrow(/unconfirmed/)
  await expect(send({ ...independent, nodeId: bound.nodeId })).rejects.toThrow(/different Ticket/)
  occupied.clear()
  await host.call(null, ['goal', 'continuation-action', '--goal', goalId, '--loop', workflowLoopId, '--action', 'pause',
    '--revision', String(continuation.revision), '--operation-id', 'pause-dispatch'])
  await expect(send(bound)).rejects.toThrow(/active original Goal continuation/)
  expect((await send(independent)).delegations).toEqual(result.delegations)
  expect((await host.rpc.call('goal.plan', { goalId }, supervisor)).delegations).toHaveLength(1)
})

it('holds one worker slot across simultaneous independent Ticket attempts and preserves a real open claim', async () => {
  const { host, input, send, supervisor, credentials, occupied } = await work()
  const { goalId, expectedRevision } = input(0)
  const race = await Promise.allSettled([send(input(1)), send(input(2))])
  expect(race.filter(value => value.status === 'fulfilled')).toHaveLength(1)
  const attempts = (await host.rpc.call('goal.plan', { goalId }, supervisor)).delegations
  expect(attempts).toHaveLength(1)
  const next = attempts[0]!.planNodeId === input(1).nodeId ? input(2) : input(1)
  const opened = await host.rpc.call('goal.plan.assignment', { goalId, expectedRevision, nodeId: next.nodeId, operationId: 'open',
    assignment: { kind: 'open' } }, supervisor)
  occupied.clear()
  await expect(send({ ...next, expectedRevision: opened.plan!.revision })).rejects.toThrow(/claim/)
  const reader = credentials('draft')
  const list = await host.rpc.call('goal.plan.active', { goalId, view: 'claimable' }, reader)
  const claimToken = list.goals[0]!.nodes[0]!.claimToken!
  const claimed = await host.rpc.call('goal.plan.claim', { goalId, nodeId: next.nodeId, claimToken, operationId: 'claim' }, reader)
  const saved = await send({ ...next, expectedRevision: claimed.plan!.revision })
  expect(saved.delegations.at(-1)).toMatchObject({ workerAgentSessionId: 'draft', claimOperationId: 'claim', planNodeId: next.nodeId })
})

it('reconciles lost remote intake at the assigned worker without assigning another branch or sending fresh input', async () => {
  const remote = await crossHostOwner(cleanup, 'remote', ['draft'])
  const { host, supervisor, input, send, occupied } = await work(remote)
  const dispatch = input(0)
  await expect(send(dispatch)).rejects.toThrow(/draft, queue/)
  occupied.clear()
  remote.loseNextIntakeAck()
  await expect(send(dispatch)).rejects.toThrow(/receipt|intake|acknowledg|remote/i)
  const original = (await host.rpc.call('goal.plan', { goalId: dispatch.goalId }, supervisor)).delegations
  expect(original).toHaveLength(1)
  expect(original[0]!.linkedAt).toBeUndefined()
  const message = await remote.rpc.call('message.read', { hostId: 'local', messageId: original[0]!.sourceMessageId },
    { credentials: { agentSessionId: 'draft', capability: remote.original.capability } })
  expect(message.message?.envelope.body).toBe(original[0]!.text)
  const restored = await send(dispatch)
  expect(restored.delegations).toHaveLength(1)
  expect(restored.delegations[0]).toMatchObject({ workerHostId: 'other', workerAgentSessionId: 'draft',
    sourceMessageId: original[0]!.sourceMessageId, threadId: original[0]!.threadId, linkedAt: expect.any(Number) })
  expect((await send(dispatch)).delegations).toEqual(restored.delegations)
  expect(remote.native.stop).not.toHaveBeenCalled()
})

it('waits on a new draft before retrying an unsubmitted operation and keeps requested changes in the same thread', async () => {
  const { host, send, credentials, input, occupied, supervisor } = await work()
  const next = input(1), { goalId, operationId, nodeId } = next
  const interruption = vi.spyOn(DemandStore.prototype, 'confirmDelegationSubmission').mockRejectedValueOnce(Error('Interrupted before send'))
  await expect(send(next)).rejects.toThrow(/Interrupted before send/)
  interruption.mockRestore()
  occupied.add('free')
  await expect(send(next)).rejects.toThrow(/draft, queue/)
  occupied.clear()
  const original = (await send(next)).delegations[0]!
  expect(original.workerAgentSessionId).toBe('free')
  await host.rpc.call('goal.report', { goalId, operationId, report: {
    operationId: 'report', replyMessageId: 'reply', authorAgentSessionId: 'free',
    grounding: { alignmentRevision: 1, summary: 'Check artifact', checks: [
      { criterionId: 'proof', outcome: 'gap', note: 'Incomplete', evidence: ['artifact.txt'] }] }
  } }, credentials('free'))
  const result = await host.rpc.call('goal.collect', { goalId, operationId,
    collection: { operationId: 'collect', replyMessageId: 'reply' } }, supervisor)
  const deliveryHash = result.delegations[0]!.report!.delivery!.hash
  await host.rpc.call('goal.plan.review', { goalId, review: { operationId: 'changes', nodeId,
    delegationOperationId: operationId, deliveryHash, verdict: 'changes', note: 'Restore the missing section',
    check: { command: 'cat artifact.txt', result: 'Incomplete', evidence: ['artifact.txt'] } } })
  const current = await host.rpc.call('goal.plan', { goalId }, supervisor)
  const rework = await send({ ...next, expectedRevision: current.plan!.revision, operationId: 'rework' })
  expect(rework.delegations.at(-1)).toMatchObject({ workerAgentSessionId: original.workerAgentSessionId,
    threadId: original.threadId, text: expect.stringContaining('Restore the missing section') })
})

it('continues to an available worker when the first group of status reads never answers', async () => {
  const slow = ['a', 'b', 'c', 'd']
  const { host, send, input, reads } = await work(undefined, slow)
  const core = host.client(), status = core.statusAgent.bind(core)
  const observed = new Set<string>()
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const spy = vi.spyOn(core, 'statusAgent').mockImplementation(async (id, ...args) => {
    if (slow.includes(id)) {
      observed.add(id)
      await pending
    }
    return await status(id, ...args)
  })
  try {
    const result = await send(input(1))
    expect(observed).toEqual(new Set(slow))
    expect(result.delegations).toHaveLength(1)
    expect(result.delegations[0]).toMatchObject({ workerAgentSessionId: 'free', linkedAt: expect.any(Number) })
    expect(reads.some(id => slow.includes(id))).toBe(false)
    expect(host.native.stop).not.toHaveBeenCalled()
  } finally {
    spy.mockRestore()
    release()
  }
})

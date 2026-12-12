import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DemandStore } from '@agentmux/demand'
import { originalDelegationIntent } from '@agentmux/demand/delegations'
import { AgentMuxControlServer, AgentMuxError } from '@agentmux/core'
import { parseGoalDelegationRpcResult } from '@agentmux/core/goal-delegation'
import { crossHostOwner, trust, type CrossHostCleanup } from './helpers/goal-cross-host-fixture.js'

const cleanup: CrossHostCleanup = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

type Owner = Awaited<ReturnType<typeof crossHostOwner>>

// Supply a private idle protocol at the Provider boundary. The original Host, Core,
// journal, fences and delivery path still have to accept the exact reference.
function idleProtocol(host: Owner) {
  const client = host.client(), provider = client.providers.get('claude')
  const native = vi.fn(async (_wire: string) => ({ outcome: 'admitted' as const, queuedSubmissionId: 'private-native-notice' }))
  const evidence = vi.fn(async () => ({ state: 'idle' as const, sourceId: 'private-source', id: 'private-idle' }))
  const { kernel } = client as unknown as typeof host.original.inner
  const status = vi.fn(async (id: string) => ({ ...host.original.run(id), pid: 1234 as number | null }))
  kernel.status = status
  client.providers.replace({ ...provider,
    catalog: { ...provider.catalog, capabilities: { ...provider.catalog.capabilities,
      nativeConversationInput: { ...provider.catalog.capabilities.nativeConversationInput!, idleQueue: true } } },
    readPromptExecutionEvidence: evidence,
    prepareNativeInput: async (_context, target) => ({ plan: { kind: 'native-rpc', protocolId: 'private-capability',
      sourceId: JSON.stringify([target.providerId, target.nativeSessionId]), threadId: target.nativeSessionId,
      actorId: 'private-writer', operation: 'queue-idle' }, assertCurrent: async () => {}, dispose: async () => {}, send: native }) })
  return { native, evidence, provider, status }
}

async function completedTurn(host: Owner, id: string, nativeTurnId: string) {
  const previous = (await host.original.store.readMetadata(id))!, at = Date.now()
  await host.original.store.compareAndSwapMetadata(previous, { ...previous, updatedAt: at, semanticStatus: {
    state: 'done', source: 'native-hook', observedAt: at, stateEnteredAt: at, nativeTurnId } })
  await (host.client() as unknown as typeof host.original.inner).registry.load('local')
}

async function work(remote?: Owner, slow: string[] = [], explore = false, fresh = false) {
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
  if (explore) await host.call(null, ['goal', 'update', '--goal', goalId, '--alignment', JSON.stringify({
    summary: 'Readable work', boundaries: [{ id: 'proof', is: 'keep the original place', isNot: 'jump to the newest entry' }] })])
  else await host.rpc.call('goal.update', { goalId, patch: { alignment: { summary: 'Original artifacts',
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
  const protocol = idleProtocol(host)
  if (remote) idleProtocol(remote)
  for (const id of people.slice(1)) {
    if (fresh && id === 'free') continue
    await completedTurn(id === 'draft' && remote ? remote : host, id, id + '-turn')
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
  return { host, supervisor, input, reads, occupied, send, credentials, continuation, protocol }
}

it('wakes a newly idle worker once through the original message without manufacturing a completed turn', async () => {
  const { host, input, send, protocol, credentials } = await work(undefined, [], false, true)
  const passive = await host.client().statusAgent('free')
  expect(passive.session.semanticStatus?.state).not.toBe('done')
  expect(protocol.evidence).not.toHaveBeenCalled()
  protocol.evidence.mockImplementationOnce(async () => {
    await host.client().statusAgent('free') // A concurrent passive refresh cannot invalidate the same facts.
    return { state: 'idle', sourceId: 'private-source', id: 'private-idle' }
  })
  const request = input(1)
  const saved = (await send(request)).delegations[0]!
  expect(saved.workerAgentSessionId).toBe('free')
  await vi.waitFor(async () => {
    const result = await host.rpc.call('message.read', { hostId: 'local', messageId: saved.sourceMessageId }, credentials('free'))
    expect(result.message?.notification).toMatchObject({ state: 'submitted' })
  })
  expect(protocol.native.mock.calls[0]?.[0]).toContain(saved.sourceMessageId)
  expect((await send(request)).delegations[0]).toEqual(saved)
  expect(protocol.native).toHaveBeenCalledTimes(1)
  expect(host.native.stop).not.toHaveBeenCalled()
})

it('does not reserve an idle worker on a turn-end-only protocol even after successful completion', async () => {
  const { host, input, send, protocol, supervisor, reads } = await work()
  host.client().providers.replace(protocol.provider)
  const request = input(1)
  await expect(send(request)).rejects.toThrow(/turn-end/)
  const { turnEndDecision: _turnEnd, ...hook } = protocol.provider.hook
  host.client().providers.replace({ ...protocol.provider, hook })
  await expect(send(request)).rejects.toThrow(/\(none\)/)
  expect((await host.rpc.call('goal.delegations', { goalId: request.goalId }, supervisor)).delegations).toEqual([])
  expect(reads).toEqual([])
})

it('requires the exact live native target and keeps a healthy worker through a locator read gap', async () => {
  const { host, input, send, protocol, reads } = await work()
  const request = input(0)
  protocol.status.mockImplementation(async id => host.original.run(id))
  await expect(send(request)).rejects.toThrow(/unconfirmed/)
  expect(reads).toEqual([])
  protocol.status.mockImplementation(async id => ({ ...host.original.run(id), pid: 1234 }))
  const observe = async (state: 'changed' | 'unknown') => {
    const previous = (await host.original.store.readMetadata('draft'))!, at = Date.now()
    const { observedNativeHandle: _old, ...record } = previous
    await host.original.store.compareAndSwapMetadata(previous, { ...record, updatedAt: at,
      ...(state === 'changed' ? { observedNativeHandle: { kind: 'provider' as const, providerId: previous.providerId, sessionId: 'changed-target' } } : {}),
      nativeSourceObservation: {
        state, run: previous.run, observedAt: at, reason: 'private observation' } })
    await (host.client() as unknown as typeof host.original.inner).registry.load('local')
  }
  await observe('changed')
  await expect(send(request)).rejects.toThrow(/unconfirmed/)
  expect(reads).toEqual([])
  await observe('unknown')
  await expect(send(request)).rejects.toThrow(/draft, queue/)
  expect(reads).toEqual(['draft'])
  expect(protocol.native).not.toHaveBeenCalled()
})

it('does not reserve or inspect drafts on missing evidence or a turn change during the original read', async () => {
  const { host, input, send, supervisor, protocol, reads } = await work(undefined, [], false, true)
  const request = input(1)
  protocol.evidence.mockRejectedValueOnce(Error('private read gap'))
  await expect(send(request)).rejects.toThrow(/unconfirmed/)
  protocol.evidence.mockImplementationOnce(async () => {
    await completedTurn(host, 'free', 'later-turn')
    return { state: 'idle', sourceId: 'private-source', id: 'previous-idle' }
  })
  await expect(send(request)).rejects.toThrow(/unconfirmed/)
  expect(reads).not.toContain('free')
  expect((await host.rpc.call('goal.delegations', { goalId: request.goalId }, supervisor)).delegations).toEqual([])
  expect(protocol.native).not.toHaveBeenCalled()
})

async function askToPause(host: Awaited<ReturnType<typeof work>>['host'], goalId: string) {
  const { goal } = await host.call(null, ['goal', 'inspect', '--goal', goalId])
  const decide = (operation: string, action: object) => host.call('supervisor',
    ['goal', 'decision', '--goal', goalId, '--operation-id', operation, '--input', '-'], action)
  await decide('choose-direction', { kind: 'ask', basis: goal.closureBasis,
    question: 'Which evidence should we collect?', context: 'The checks depend on the target.',
    options: [{ id: 'local', label: 'Local', consequence: 'Use the local build.' },
      { id: 'release', label: 'Release', consequence: 'Wait for a release.' }], recommendedId: 'local' })
  return () => decide('withdraw-question', { kind: 'withdraw', decisionId: 'choose-direction' })
}

it('holds a prepared workflow before first send while awaiting a decision and keeps its original receipt', async () => {
  const { host, send, input, supervisor, credentials, occupied } = await work()
  const next = input(1), { goalId } = next
  const interrupted = vi.spyOn(DemandStore.prototype, 'confirmDelegationSubmission').mockRejectedValueOnce(Error('Interrupted before send'))
  await expect(send(next)).rejects.toThrow(/Interrupted before send/)
  interrupted.mockRestore()
  const saved = (await host.rpc.call('goal.delegations', { goalId }, supervisor)).delegations[0]!
  const intent = originalDelegationIntent(saved)
  const submit = () => host.rpc.call('goal.delegate', { goalId, intent }, supervisor)
  const withdraw = await askToPause(host, goalId)
  // The Loop can already have paused. If still active, the Goal writer owns the final decision check.
  await expect(submit()).rejects.toThrow(/active original Goal continuation|decision/)
  const source = await host.rpc.call('message.read', { hostId: 'local', messageId: saved.sourceMessageId }, credentials('free'))
  expect(source.message).toBeFalsy()
  expect((await host.rpc.call('goal.delegations', { goalId }, supervisor)).delegations).toMatchObject([{ operationId: next.operationId }])
  await withdraw()
  occupied.add('free')
  await expect(submit()).rejects.toThrow(/draft, queue/)
  occupied.clear()
  const receipt = (await submit()).delegations[0]!
  expect(receipt).toMatchObject({ operationId: next.operationId, sourceMessageId: saved.sourceMessageId, linkedAt: expect.any(Number) })
  expect((await send(next)).delegations[0]).toEqual(receipt)
})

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
  const revise = { ...next, expectedRevision: current.plan!.revision, operationId: 'rework' }
  // The report does not establish another idle boundary for the worker.
  await expect(send(revise)).rejects.toThrow(/unconfirmed/)
  await completedTurn(host, 'free', 'reported-turn')
  const rework = await send(revise)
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

it('a direction and parallel delivery survive the real CLI, dispatch, lost artifact and original plan readback', async () => {
  const { host, supervisor, credentials, input, send, continuation } = await work(undefined, [], true)
  const next = input(1), { goalId, nodeId, operationId } = next
  expect(continuation.initialDelivery.prompt).toContain('jump to the newest entry')
  const revision = { operationId: 'parallel', expectedRevision: next.expectedRevision, alignmentRevision: 1,
    explanation: { reason: 'Another worker already implemented this', evidence: ['project/parallel.txt'] },
    recheck: { kind: 'existing-work' as const, nodeId } }
  const command = ['goal', 'plan', 'revise', '--input', '-']
  const saved = await host.call('supervisor', command, { goalId, revision })
  expect(saved.plan.history.at(-1)).toMatchObject({ recheck: { target: revision.recheck, affected: [] } })
  expect(saved.delegations).toHaveLength(0)
  expect((await host.call('supervisor', command, { goalId, revision })).plan.revision).toBe(2)
  const delivery = (await send({ ...next, expectedRevision: 2 })).delegations[0]!
  expect(delivery.text).toContain('project/parallel.txt')
  expect(delivery.capturedCriteria[0]?.text).toContain('jump to the newest entry')
  const request = { goalId, revision: { operationId: 'transfer', expectedRevision: 2, alignmentRevision: 1, explanation: revision.explanation,
    recheck: { kind: 'takeover' as const, nodeId, delegationOperationId: operationId, workerRunId: 'run-free' } } }
  await expect(host.rpc.call('goal.plan.revise', request, supervisor)).rejects.toThrow(/person/)
  await expect(host.rpc.call('goal.plan.revise', { ...request, revision: { ...request.revision,
    recheck: { ...request.revision.recheck, kind: 'execution-ended' as const } } }, supervisor)).rejects.toThrow(/Run receipt/)
  await host.rpc.call('goal.report', { goalId, operationId, report: {
    operationId: 'parallel-report', replyMessageId: 'reply', authorAgentSessionId: 'free',
    grounding: { alignmentRevision: 1, summary: 'Verified existing artifact', checks: [
      { criterionId: 'proof', outcome: 'met', note: 'Stayed on the same paragraph', evidence: ['project/parallel.txt'] }] }
  } }, credentials('free'))
  const result = await host.rpc.call('goal.collect', { goalId, operationId, collection: { operationId: 'receive', replyMessageId: 'reply' } }, supervisor)
  const deliveryHash = result.delegations[0]!.report!.delivery!.hash
  const reviewed = await host.rpc.call('goal.plan.review', { goalId, review: { operationId: 'pass', nodeId,
    delegationOperationId: operationId, deliveryHash, verdict: 'pass', note: 'Checked the counterexample',
    check: { command: 'cat artifact.txt', result: 'Present', evidence: ['project/parallel.txt'] } } })
  expect(reviewed.planState?.done).toBe(1)
  const completionHash = reviewed.plan!.reviews[0]!.completion!.hash
  const lost = await host.call('supervisor', command, { goalId, revision: {
    operationId: 'lost', expectedRevision: 2, alignmentRevision: 1, explanation: { reason: 'Reproduction failed', evidence: ['logs/recheck.log'] },
    recheck: { kind: 'delivery-lost', nodeId, delegationOperationId: operationId, completionHash } } })
  expect(lost.planState.done).toBe(0)
  expect(lost.planState.nodes[1]).toMatchObject({ state: 'ready', attempt: null, attempts: 1 })
  expect(lost.plan.reviews[0].completion.hash).toBe(completionHash)
  await host.stop(); await host.start()
  const restored = await host.call(null, ['goal', 'plan', '--goal', goalId])
  expect(restored.plan.history.at(-1).recheck.affected).toEqual([{ nodeId, delegationOperationId: operationId }])
  expect(restored.goalState.alignment.boundaries).toEqual([{ id: 'proof', is: 'keep the original place', isNot: 'jump to the newest entry' }])
  expect(restored.planState.done).toBe(0)
})

it('reconciles work already covered through the original Goal CLI without issuing a pass', async () => {
  const { host, input, supervisor } = await work()
  const { goalId } = input(0)
  const inspect = () => host.call(null, ['goal', 'plan', '--goal', goalId])
  const evidence = ['project/parallel.txt']
  const report = (summary: string) => host.call(null, ['goal', 'update', '--goal', goalId, '--grounding', JSON.stringify({
    alignmentRevision: 1, summary, checks: [{ criterionId: 'proof', outcome: 'met', note: 'Read the actual artifact', evidence }] })])
  expect((await inspect()).planState.scopeReview).toBeUndefined()
  await report('Verified in project')
  const before = await inspect(), retire = before.planState.scopeReview
  const active = async () => (await host.rpc.call('goal.plan.active', { goalId, view: 'manage' }, supervisor)).goals[0]!
  expect((await active()).nodes.map(node => node.next)).toEqual(Array(3).fill('review-scope'))
  expect(retire).toEqual({ submissionId: expect.any(String), workRound: 0, nodeIds: [0, 1, 2].map(n => input(n).nodeId) })
  const revision = { expectedRevision: 1, operationId: 'scope', alignmentRevision: 1, retire,
    explanation: { reason: 'The other team delivered all three artifacts', evidence } }
  await report('Verified again after a change')
  await expect(host.rpc.call('goal.plan.revise', { goalId, revision }, supervisor)).rejects.toThrow(/original report/)
  revision.retire = (await inspect()).planState.scopeReview
  const apply = () => host.call('supervisor', ['goal', 'plan', 'revise', '--input', '-'], { goalId, revision })
  const saved = await apply()
  expect(saved.plan.history.at(-1)).toMatchObject({ retiredFor: { submissionId: revision.retire.submissionId, workRound: 0 }, changedNodes: retire.nodeIds })
  expect((await apply()).plan.revision).toBe(2)
  const current = await inspect()
  expect(current.planState).toMatchObject({ done: 0, total: 0, next: [] })
  expect(current.planState.scopeReview).toBeUndefined()
  expect(await active()).toMatchObject({ total: 0, done: 0, resultState: 'awaiting-acceptance', nodes: [] })
  expect(current.plan.reviews).toEqual([])
  expect(current.delegations).toEqual([])
  const { goal } = await host.call(null, ['goal', 'inspect', '--goal', goalId])
  expect(goal).toMatchObject({ status: 'in_review', grounding: { acceptedAt: null, checks: [{ outcome: 'met' }] } })
})

it('dispatches independent work beside the exact held Supervisor input without resuming it', async () => {
  const { host, input, supervisor, continuation } = await work()
  const request = input(1), { goalId, nodeId, workflowLoopId, operationId } = request
  const before = (await host.original.store.readMetadata('supervisor'))!, observedAt = Math.max(Date.now(), before.updatedAt + 1)
  await host.original.store.compareAndSwapMetadata(before, { ...before, updatedAt: observedAt,
    semanticStatus: { state: 'done', source: 'native-hook', observedAt, stateEnteredAt: observedAt, nativeTurnId: 'after-start' } })
  await (host.client() as unknown as typeof host.original.inner).registry.load('local')
  const submit = vi.spyOn(host.client(), 'submitAgentPrompt').mockRejectedValueOnce(new AgentMuxError('Lost ACK', 'AGENT_TURN_END_UNCONFIRMED'))
  const action = (action: string, revision: number) => host.call(null, ['goal', 'continuation-action', '--goal', goalId,
    '--loop', workflowLoopId, '--action', action, '--revision', String(revision), '--operation-id', action + '-' + revision])
  const first = (await action('check', continuation.revision)).continuation
  expect(first).toMatchObject({ status: 'paused', pause: { reason: 'input-unconfirmed' } })
  const heldInput = first.pendingCompletion.operationId
  const checked = (await action('check', first.revision)).continuation
  expect(checked).toMatchObject({ status: 'paused', pendingCompletion: first.pendingCompletion })
  const dispatch = (heldInput?: string) => host.rpc.call('goal.plan.dispatch', { ...request, ...(heldInput ? { heldInput } : {}) }, supervisor)
  await expect(dispatch()).rejects.toThrow(/active original/)
  await expect(dispatch('other-operation'), 'a different held input cannot authorize dispatch').rejects.toThrow(/active original/)
  const withdraw = await askToPause(host, goalId)
  await expect(dispatch(heldInput)).rejects.toThrow(/decision/)
  expect((await host.rpc.call('goal.delegations', { goalId }, supervisor)).delegations).toEqual([])
  await withdraw()
  const saved = await host.call('supervisor', ['goal', 'plan', 'dispatch', '--goal', goalId, '--node', nodeId, '--revision',
    '1', '--loop', workflowLoopId, '--operation-id', operationId, '--held-input', heldInput])
  expect(saved.delegations).toMatchObject([{ planNodeId: nodeId, operationId, workerAgentSessionId: 'free', linkedAt: expect.any(Number) }])
  expect((await dispatch(heldInput)).delegations).toEqual(saved.delegations)
  await expect(dispatch()).rejects.toThrow(/different Ticket/)
  const result = await host.call(null, ['goal', 'inspect', '--goal', goalId])
  expect(result.goalContinuations).toMatchObject([{ status: 'paused', pendingCompletion: first.pendingCompletion }])
  await action('pause', checked.revision)
  await expect(host.rpc.call('goal.plan.dispatch', { ...input(2), heldInput }, supervisor)).rejects.toThrow(/active original|draft, queue/)
  expect(submit).toHaveBeenCalledOnce()
})

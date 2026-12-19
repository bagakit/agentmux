import { afterEach, expect, it, vi } from 'vitest'
import { DemandStore } from '@agentmux/demand'
import { AgentMuxControlServer, type AgentMuxClientEvent } from '@agentmux/core'
import { join } from 'node:path'
import { crossHostOwner, type CrossHostCleanup } from './helpers/goal-cross-host-fixture.js'
import { GoalAdvanceObserver } from '../src/goal-advance-observer.js'

const cleanup: CrossHostCleanup = []
afterEach(async () => { vi.useRealTimers(); for (const release of cleanup.splice(0).reverse()) await release(); vi.restoreAllMocks(); vi.unstubAllEnvs() })
async function fixture() {
  const owner = await crossHostOwner(cleanup, 'plan-revision-owner', ['supervisor', 'worker-a', 'worker-b', 'reviewer'])
  const goalId = (await owner.call('supervisor', ['goal', 'create', '--title', 'Keep original plan work', '--status', 'in_progress', '--session', 'supervisor',
    '--assignees', JSON.stringify(['supervisor', 'worker-a', 'worker-b', 'reviewer']), '--supervisor', 'supervisor', '--risk', 'low', '--confirm', 'user', '--operation-id', 'create-original'])).goal.id
  await owner.call(null, ['goal', 'update', '--goal', goalId, '--alignment', JSON.stringify({ summary: 'Original plan scope', criteria: [{ id: 'original', text: 'The original criterion remains independently checkable.' }], openQuestions: [] })])
  const node = { id: 'original-node', title: 'Original node', outcome: 'Deliver the original result', dependsOn: [], criterionIds: ['original'],
    check: 'node --test checks/original.test.mjs', executor: { hostId: 'local', agentSessionId: 'worker-a' } }
  const revision = { operationId: 'plan-1', expectedRevision: 0, alignmentRevision: 1, nodes: [node] }
  const published = await owner.call('supervisor', ['goal', 'plan', 'revise', '--input', '-'], { goalId, revision })
  const read = () => owner.call('supervisor', ['goal', 'plan', '--goal', goalId])
  return { owner, goalId, node: published.plan.nodes[0] as typeof node, revision, read }
}

it('rejects a delayed report operation after reopening and accepts a new inspection with the same evidence', async () => {
  const { owner, goalId, node, read } = await fixture()
  await owner.call(null, ['goal', 'confirm', '--goal', goalId, '--revision', '1'])
  const grounding = { alignmentRevision: 1, summary: 'Checked the original result',
    checks: [{ criterionId: 'original', outcome: 'met' as const, note: '', evidence: ['checks/original.log'] }] }
  const submit = (operationId: string) => owner.rpc.call('goal.update', { goalId, operationId, patch: { grounding } })
  const original = await submit('original-report')
  expect(original.goal.planState?.scopeReview).toMatchObject({ workRound: 0, nodeIds: [node.id] })
  await owner.call(null, ['goal', 'update', '--goal', goalId, '--status', 'done'])
  await owner.call(null, ['goal', 'update', '--goal', goalId, '--status', 'in_progress'])
  await owner.stop()
  await owner.start()
  const reopened = await read()
  expect(reopened.planState.scopeReview).toBeUndefined()
  await expect(submit('original-report')).rejects.toThrow(/original report/i)
  expect((await read()).planState.scopeReview).toBeUndefined()
  await expect(submit('unrecorded-report')).rejects.toThrow(/current Goal version/)
  const latest = await owner.rpc.call('goal.inspect', { goalId })
  const current = await owner.call(null, ['goal', 'update', '--goal', goalId, '--operation-id', 'new-report',
    '--grounding', JSON.stringify(grounding), '--expected-updated-at', String(latest.goal!.updatedAt)])
  expect(current.goal.planState?.scopeReview).toMatchObject({ workRound: 1, nodeIds: [node.id] })
  expect(current.goal.planState?.scopeReview?.submissionId).not.toBe(original.goal.planState?.scopeReview?.submissionId)
})

it('preserves the revision explanation across the public CLI, replay and an owner restart', async () => {
  const { owner, goalId, node, read } = await fixture()
  const explanation = { reason: 'The stop receipt covers delivery only.', evidence: ['checks/stop.json@a19'], decisionNeeded: 'May we run a second host?' }
  const revision = { operationId: 'explain-revision', expectedRevision: 1, alignmentRevision: 1, nodes: [node], explanation }
  const revise = ['goal', 'plan', 'revise', '--input', '-']
  const published = await owner.call('supervisor', revise, { goalId, revision })
  expect(published.plan.history[0]).not.toHaveProperty('explanation')
  expect(published.plan.history[1]).toMatchObject({ operationId: revision.operationId, explanation })
  expect(published.plan.history[1]).not.toHaveProperty('changedNodes')
  expect((await owner.call('supervisor', revise, { goalId, revision })).plan.history).toEqual(published.plan.history)
  const changed = await owner.cli('supervisor', revise, { goalId, revision: { ...revision, explanation: { reason: 'A different finding.' } } })
  expect(changed.code).not.toBe(0)
  expect(changed.stdout + changed.stderr).toContain('different content')

  const append = ['goal', 'plan', 'append', '--goal', goalId, '--alignment-revision', '1', '--operation-id', 'followup', '--input', '-']
  const input = { nodes: [{ ...node, id: 'new-check', dependsOn: [node.id] }], explanation: { reason: 'Add the missing check.' } }
  await owner.call('supervisor', append, input)
  await owner.stop()
  await owner.start()
  const restored = await read()
  expect(restored.plan.history.map((entry: { explanation?: unknown }) => entry.explanation)).toEqual([undefined, explanation, input.explanation])
  expect(restored.planState.nodes.map((n: { state: string }) => n.state)).toEqual(['ready', 'waiting'])
  expect(restored.plan.reviews).toHaveLength(0)

  const tooMany = await owner.cli('supervisor', revise, { goalId, revision: { ...revision, operationId: 'too-many', expectedRevision: 3,
    explanation: { reason: 'Diagnostic report', evidence: Array(9).fill('log') } } })
  expect(tooMany.code).not.toBe(0)
  expect(tooMany.stdout + tooMany.stderr).toContain('eight evidence')
  expect((await read()).plan.history).toEqual(restored.plan.history)
})

it('wakes the idle Supervisor for an exact actionable goal without a manual loop', async () => {
  const { owner, goalId, node, read } = await fixture()
  let occupation: 'clear' | 'occupied' | 'unknown' = 'occupied'
  const reads = vi.fn()
  const desktop = new AgentMuxControlServer({ socketPath: join(owner.original.root, 'absent-desktop.sock'), coreClients: () => [],
    execute: async request => {
      if (request.operation !== 'message.pending.ls') throw Error('Only exact input observation is available')
      reads(request)
      return { operation: request.operation, agentSessionId: request.agentSessionId, messages: [],
        occupation: { runId: request.closeoutRunId!, state: occupation } }
    } })
  await desktop.start(); cleanup.push(() => desktop.stop())
  const setState = async (state: 'working' | 'done' | 'waiting', turn: string) => {
    const previous = (await owner.original.store.readMetadata('supervisor'))!, at = Date.now(), core = owner.client()
    const next = { ...previous, updatedAt: at, terminalCapability: {
      state: 'unknown' as const, mode: 'degraded' as const, reason: 'handshake-timeout' as const, run: previous.run, observedAt: at,
    }, semanticStatus: {
      state, source: 'native-hook' as const, observedAt: at, stateEnteredAt: at, nativeTurnId: turn,
    } }
    await owner.original.store.compareAndSwapMetadata(previous, next)
    const internal = core as unknown as {
      registry: { load(host: string): Promise<void> }
      publisher: { publish(event: AgentMuxClientEvent): void }
    }
    await internal.registry.load('local')
    internal.publisher.publish({ type: 'agent-status', agentSessionId: 'supervisor', state,
      evidence: { source: 'native-hook', observedAt: at } })
  }
  const original = owner.client(), submitOriginal = original.submitAgentPrompt.bind(original)
  const timers = vi.spyOn(GoalAdvanceObserver.prototype as unknown as {
    scheduleAdvance(goalId: string, candidate: unknown, delay: number): void
  }, 'scheduleAdvance')
  vi.spyOn((original as unknown as { screenEvidence: { wait(): Promise<number> } }).screenEvidence, 'wait').mockResolvedValue(0)
  const submitted = vi.spyOn(original, 'submitAgentPrompt').mockImplementation(async (...args) => {
    await submitOriginal(...args)
    throw Error('The original Host lost this exact reply from Core.')
  })
  const { plan, ticketLinks } = await owner.call('supervisor', ['goal', 'plan', 'revise', '--input', '-'], {
    goalId, revision: { operationId: 'idle-frontier', expectedRevision: 1, alignmentRevision: 1,
      nodes: [node, ...['nav', 'groups', 'pins', 'join', 'validate'].map(id => ({
        ...node, id, title: id, executor: null, dependsOn: id === 'join' || id === 'validate' ? [node.id] : [],
      }))] },
  })
  const before = await read()
  expect(before.planState.nodes.map((item: { state: string; attempts: number }) => [item.state, item.attempts])).toEqual([
    ['ready', 0], ['ready', 0], ['ready', 0], ['ready', 0], ['waiting', 0], ['waiting', 0],
  ])
  await setState('done', 'original-idle')
  expect(await original.statusAgent('supervisor')).toMatchObject({
    session: { terminalCapability: { reason: 'handshake-timeout' } },
    observation: { process: 'running', semantic: 'idle', readiness: 'pending' },
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  await owner.call(null, ['goal', 'confirm', '--goal', goalId, '--revision', '1'])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(submitted).not.toHaveBeenCalled()
  // Confirmation alone by a person does not request input. Use a current Supervisor confirmation of a new scope.
  await owner.call(null, ['goal', 'update', '--goal', goalId, '--alignment', JSON.stringify({
    summary: 'Current independently checkable scope',
    criteria: [{ id: 'original', text: 'The original criterion remains independently checkable.' }], openQuestions: [],
  })])
  await owner.call('supervisor', ['goal', 'confirm', '--goal', goalId, '--revision', '2'])
  await vi.waitFor(() => expect(reads).toHaveBeenCalled(), { timeout: 8_000, interval: 20 })
  expect(reads).toHaveBeenCalledWith(expect.objectContaining({ agentSessionId: 'supervisor', closeoutRunId: 'run-supervisor' }))
  expect(submitted).not.toHaveBeenCalled()
  await setState('waiting', 'original-permission')
  occupation = 'clear'
  await vi.advanceTimersByTimeAsync(60_000)
  expect(submitted).not.toHaveBeenCalled()
  const oldReads = reads.mock.calls.length
  await setState('done', 'idle-after-permission')
  await vi.waitFor(() => expect(reads.mock.calls.length).toBeGreaterThan(oldReads), { timeout: 8_000, interval: 20 })
  await vi.waitFor(() => expect(timers.mock.calls.some(([id, , delay]) => id === goalId && delay > 28_000 && delay <= 30_000)).toBe(true),
    { timeout: 5_000, interval: 20 })
  await vi.advanceTimersByTimeAsync(28_000)
  expect(submitted).not.toHaveBeenCalled()
  await setState('working', 'another-task')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(submitted).not.toHaveBeenCalled()
  await setState('done', 'idle-after-other-work')
  const lastReads = reads.mock.calls.length
  await vi.waitFor(() => expect(reads.mock.calls.length).toBeGreaterThan(lastReads), { timeout: 8_000, interval: 20 })
  await vi.advanceTimersByTimeAsync(31_000)
  await vi.waitFor(() => expect(submitted).toHaveBeenCalledOnce(), { timeout: 8_000, interval: 20 })
  const readDelivery = () => owner.rpc.call('goal.delegations', { goalId })
  await vi.waitFor(async () => expect((await readDelivery()).patrolObservations).toContainEqual(expect.objectContaining({
    state: 'delivered', reason: expect.stringContaining('Ticket progress'),
  })), { timeout: 8_000, interval: 20 })
  const submission = submitted.mock.calls[0]![0]
  expect(submission).toMatchObject({ agentSessionId: 'supervisor', expectedRun: { runId: 'run-supervisor' } })
  expect(submission.agentMuxNote).toContain(ticketLinks[0])
  expect(submission.agentMuxNote).toContain(`Confirmed proposal 2, plan revision ${plan.revision}`)
  expect(submission.agentMuxNote).toContain('original plan records this Ticket as ready')
  expect((await readDelivery()).planState?.done).toBe(0)
  const { goal, goalContinuations } = await owner.call('supervisor', ['goal', 'inspect', '--goal', goalId])
  expect(goalContinuations).toEqual([])
  expect(goal.patrols.filter((item: { purpose?: string }) => item.purpose === 'advance')).toHaveLength(1)
  expect(goal.dispatches ?? []).toEqual([])
  expect(owner.native.input).toHaveBeenCalled()
  const writes = owner.native.input.mock.calls.length
  await owner.stop(); await owner.start()
  await vi.advanceTimersByTimeAsync(120_000)
  expect((await readDelivery()).patrolObservations).toContainEqual(expect.objectContaining({ operationId: submission.operationId, state: 'delivered' }))
  expect(owner.native.input).toHaveBeenCalledTimes(writes)

  // The same Supervisor may hold another Goal. Its pauses and operation create no input for the first one.
  const second = (await owner.call('supervisor', ['goal', 'create', '--title', 'An independent managed result', '--status', 'blocked',
    '--session', 'supervisor', '--assignees', JSON.stringify(['supervisor', 'worker-a']), '--supervisor', 'supervisor',
    '--risk', 'low', '--confirm', 'user', '--operation-id', 'independent-goal'])).goal.id
  await owner.call(null, ['goal', 'update', '--goal', second, '--alignment', JSON.stringify({
    summary: 'Independent work', criteria: [{ id: 'original', text: 'Check only this other goal.' }], openQuestions: [],
  })])
  const secondPlan = await owner.call('supervisor', ['goal', 'plan', 'revise', '--input', '-'], { goalId: second,
    revision: { operationId: 'other-plan', expectedRevision: 0, alignmentRevision: 1, nodes: [{ ...node, id: 'other-ticket' }] } })
  await setState('done', 'idle-for-independent-goal')
  await owner.call('supervisor', ['goal', 'confirm', '--goal', second, '--revision', '1'])
  await vi.advanceTimersByTimeAsync(60_000)
  expect((await owner.rpc.call('goal.delegations', { goalId: second })).patrolObservations ?? []).toEqual([])
  expect(owner.native.input).toHaveBeenCalledTimes(writes)

  const unconfirmed = vi.spyOn(owner.client(), 'submitAgentPrompt').mockRejectedValue(Error('Core receipt unavailable before observation'))
  const secondReads = reads.mock.calls.length
  await owner.call(null, ['goal', 'update', '--goal', second, '--status', 'in_progress'])
  await vi.waitFor(() => expect(reads.mock.calls.length).toBeGreaterThan(secondReads), { timeout: 8_000, interval: 20 })
  await owner.call(null, ['goal', 'update', '--goal', second, '--supervisor', 'worker-a'])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(unconfirmed).not.toHaveBeenCalled()
  await owner.call(null, ['goal', 'update', '--goal', second, '--supervisor', 'supervisor'])
  await vi.waitFor(() => expect(reads.mock.calls.length).toBeGreaterThan(secondReads + 1), { timeout: 8_000, interval: 20 })
  await vi.advanceTimersByTimeAsync(32_000)
  await vi.waitFor(() => expect(unconfirmed).toHaveBeenCalledOnce(), { timeout: 8_000, interval: 20 })
  const secondInput = unconfirmed.mock.calls[0]![0]
  expect(secondInput.operationId).not.toBe(submission.operationId)
  expect(secondInput.agentMuxNote).toContain(secondPlan.ticketLinks[0])
  expect(secondInput.agentMuxNote).not.toContain(ticketLinks[0])
  const secondReceipt = () => owner.rpc.call('goal.delegations', { goalId: second })
  const originalUnknown = expect.objectContaining({ operationId: secondInput.operationId, state: 'unknown' })
  expect((await secondReceipt()).patrolObservations).toContainEqual(originalUnknown)
  await owner.stop(); await owner.start()
  await vi.advanceTimersByTimeAsync(120_000)
  expect((await secondReceipt()).patrolObservations).toContainEqual(originalUnknown)
  expect(owner.native.input).toHaveBeenCalledTimes(writes)
}, 120_000)

it('public CLI revision replay compares the full original input and rejects newly written invalid criteria without losing the current plan', async () => {
  const f = await fixture(), before = await f.read()
  const changed = await f.owner.cli('supervisor', ['goal', 'plan', 'revise', '--input', '-'], { goalId: f.goalId,
    revision: { ...f.revision, nodes: [{ ...f.node, title: 'Different payload using the same operation' }] } })
  expect(changed.code).toBe(1); expect(changed.stderr).toContain('already recorded with different content')
  const invalid = await f.owner.cli('supervisor', ['goal', 'plan', 'revise', '--input', '-'], { goalId: f.goalId,
    revision: { ...f.revision, operationId: 'invalid-new-node', expectedRevision: 1, nodes: [f.node, { ...f.node, id: 'invalid', criterionIds: [] }] } })
  expect(invalid.code).toBe(1); expect(invalid.stderr).toContain('must write at least one success criterion')
  expect((await f.read()).plan).toEqual(before.plan)
  const next = await f.owner.call('supervisor', ['goal', 'plan', 'revise', '--input', '-'], { goalId: f.goalId,
    revision: { ...f.revision, operationId: 'plan-2', expectedRevision: 1, nodes: [{ ...f.node, title: 'Explicit new revision' }] } })
  expect(next.plan.revision).toBe(2)
  const earlier = await f.owner.cli('supervisor', ['goal', 'plan', 'revise', '--input', '-'], { goalId: f.goalId, revision: f.revision })
  expect(earlier.code).toBe(1); expect(earlier.stderr).toContain('already applied at plan revision 1; the current plan is revision 2')
  expect(f.owner.native.stop).not.toHaveBeenCalled()
})

it('the public Supervisor reassigns an active plan node, preserves a late original report and delegates only the new current attempt', async () => {
  const f = await fixture()
  const intent = (worker: string, attempt: number) => ({ operationId: `delegate-${attempt}`, sourceMessageId: `source-${attempt}`, threadId: `thread-${attempt}`, hostId: 'local',
    ownerAgentSessionId: 'supervisor', ownerRunId: 'run-supervisor', workerAgentSessionId: worker, workerRunId: `run-${worker}`,
    text: 'Deliver the original result', alignmentRevision: 1, criterionIds: ['original'], planNodeId: f.node.id })
  await f.owner.call('supervisor', ['goal', 'delegate', '--input', '-'], { goalId: f.goalId, intent: intent('worker-a', 1) })
  expect((await f.read()).planState.nodes[0]).toMatchObject({ state: 'working', attempts: 1, attempt: { delegationOperationId: 'delegate-1' } })
  const changed = await f.owner.call('supervisor', ['goal', 'plan', 'revise', '--input', '-'], { goalId: f.goalId,
    revision: { ...f.revision, operationId: 'reassign-to-b', expectedRevision: 1, nodes: [{ ...f.node, executor: { hostId: 'local', agentSessionId: 'worker-b' } }] } })
  expect(changed.planState.nodes[0]).toMatchObject({ state: 'ready', attempts: 1, attempt: null })
  await f.owner.call('worker-a', ['goal', 'report', '--input', '-'], { goalId: f.goalId, operationId: 'delegate-1', report: {
    operationId: 'late-original-report', replyMessageId: 'late-original-reply', authorAgentSessionId: 'worker-a', grounding: { alignmentRevision: 1,
      summary: 'The original worker reported after reassignment', checks: [{ criterionId: 'original', outcome: 'met', evidence: ['checks/original-a.log'], note: '' }] } } })
  const late = await f.read()
  expect(late.delegations[0].report).toMatchObject({ replyMessageId: 'late-original-reply' })
  expect(late.planState.nodes[0]).toMatchObject({ state: 'ready', attempt: null })
  const forbidden = await f.owner.cli('reviewer', ['goal', 'plan', 'review', '--input', '-'], { goalId: f.goalId, review: { operationId: 'old-attempt-review',
    nodeId: f.node.id, delegationOperationId: 'delegate-1', verdict: 'pass', check: { command: f.node.check, result: 'Original result', evidence: ['checks/original-a.log'] }, note: '' } })
  expect(forbidden.code).toBe(1); expect(forbidden.stderr).toContain("must judge the node's current attempt")
  const delegated = await f.owner.call('supervisor', ['goal', 'delegate', '--input', '-'], { goalId: f.goalId, intent: intent('worker-b', 2) })
  expect(delegated.planState.nodes[0]).toMatchObject({ state: 'working', attempts: 2, attempt: { delegationOperationId: 'delegate-2' } })
  expect(delegated.delegations.map((entry: { sourceMessageId: string }) => entry.sourceMessageId)).toEqual(['source-1', 'source-2'])
  const original = await f.owner.call('supervisor', ['message', 'read', '--host', 'local', '--message-id', 'source-1'])
  expect(original.message.envelope).toMatchObject({ messageId: 'source-1', threadId: 'thread-1', recipientSessionId: 'worker-a' })
  expect(f.owner.native.stop).not.toHaveBeenCalled()
})

it('the current Supervisor collects the original worker report after reassignment', async () => {
  const f = await fixture()
  const intent = { operationId: 'original-dispatch', sourceMessageId: 'original-source', threadId: 'original-thread', hostId: 'local',
    ownerAgentSessionId: 'supervisor', ownerRunId: 'run-supervisor', workerAgentSessionId: 'worker-a', workerRunId: 'run-worker-a',
    text: f.node.outcome, alignmentRevision: 1, criterionIds: ['original'], planNodeId: f.node.id }
  await f.owner.call('supervisor', ['goal', 'delegate', '--input', '-'], { goalId: f.goalId, intent })
  await f.owner.call(null, ['goal', 'update', '--goal', f.goalId, '--supervisor', 'worker-b'])
  const report = {
    operationId: 'original-report', replyMessageId: 'original-reply', authorAgentSessionId: 'worker-a',
    grounding: { alignmentRevision: 1, summary: 'Original evidence',
      checks: [{ criterionId: 'original', outcome: 'met', evidence: ['checks/original.log'], note: '' }] }
  }
  const reported = await f.owner.call('worker-a', ['goal', 'report', '--input', '-'], { goalId: f.goalId, operationId: intent.operationId, report })
  const original = reported.delegations[0]
  expect(original.report.delivery.hash).toMatch(/^[a-f0-9]{64}$/u)

  const args = ['goal', 'collect', '--input', '-']
  const input = { goalId: f.goalId, operationId: intent.operationId,
    collection: { operationId: 'collect-original', replyMessageId: report.replyMessageId } }
  const refused = await f.owner.cli('reviewer', args, input)
  expect(refused.code).toBe(1)
  expect(refused.stderr).toContain('Only the original responsibility owner or current Supervisor')
  const collected = await f.owner.call('worker-b', args, input)
  expect(collected.goalState.supervisorSessionId).toBe('worker-b')
  expect(collected.delegations).toEqual([{ ...original, collection: expect.objectContaining({ ...input.collection,
    collector: { kind: 'agent', id: 'worker-b' } }) }])
  expect(collected.grounding.acceptedAt).toBeNull()
  expect(f.owner.native.stop).not.toHaveBeenCalled()
})

it('appends independent branches from a completed Ticket through the public CLI', async () => {
  const f = await fixture()
  const parent = f.node.id
  await f.owner.call('supervisor', ['goal', 'delegate', '--input', '-'], { goalId: f.goalId, intent: {
    operationId: 'dispatch-original', sourceMessageId: 'source-original', threadId: 'thread-original', hostId: 'local',
    ownerAgentSessionId: 'supervisor', ownerRunId: 'run-supervisor', workerAgentSessionId: 'worker-a', workerRunId: 'run-worker-a',
    text: f.node.outcome, alignmentRevision: 1, criterionIds: ['original'], planNodeId: parent,
  } })
  const report = await f.owner.call('worker-a', ['goal', 'report', '--input', '-'], { goalId: f.goalId, operationId: 'dispatch-original', report: {
    operationId: 'report-original', replyMessageId: 'reply-original', authorAgentSessionId: 'worker-a',
    grounding: { alignmentRevision: 1, summary: 'Original result', checks: [{ criterionId: 'original', outcome: 'met', evidence: ['proof:original'], note: '' }] },
  } })
  const before = await f.owner.call('reviewer', ['goal', 'plan', 'review', '--input', '-'], { goalId: f.goalId, review: {
    operationId: 'review-original', nodeId: parent, delegationOperationId: 'dispatch-original',
    deliveryHash: report.delegations[0].report.delivery.hash, verdict: 'pass', note: '',
    check: { command: f.node.check, result: 'Passed', evidence: ['proof:original'] },
  } })
  expect(before.planState.nodes[0].state).toBe('done')
  const { runtimeId, namespace } = before.address
  const args = (operationId: string, alias = runtimeId, alignment = '1') => ['goal', 'plan', 'append', '--goal', f.goalId,
    '--alignment-revision', alignment, '--operation-id', operationId, '--runtime', alias, '--namespace', namespace, '--input', '-']
  const next = { ...f.node, id: 'follow-up', title: 'Follow up', dependsOn: [parent], executor: null }
  const later = { ...next, id: 'verify-follow-up', title: 'Verify follow-up', dependsOn: [next.id] }
  const branchA = { nodes: [later, next] }
  const branchB = { nodes: [{ ...next, title: 'Independent branch' }] }
  const skill = await f.owner.cli('supervisor', ['goal', '--skill'])
  expect(skill.code).toBe(0)
  expect(skill.stdout).toContain('Keep decomposition and follow-up work within the original Goal')
  const denial = await f.owner.cli('worker-a', args('not-supervisor'), branchA)
  expect(denial.stderr).toContain('current Supervisor or a person')
  expect((await f.owner.cli('supervisor', args('wrong-owner', 'unrelated-runtime'), branchA)).stderr).toContain('another Goal owner')
  expect((await f.owner.cli('supervisor', args('wrong-alignment', runtimeId, '2'), branchA)).stderr).toContain('current Goal proposal version')
  expect((await f.owner.cli('supervisor', args('unknown-predecessor'), { nodes: [{ ...next, dependsOn: ['unpublished'] }] })).stderr).toContain('not in this plan')
  expect((await f.owner.cli('supervisor', args('cannot-replace'), { nodes: [{ ...next, id: parent }] })).stderr).toContain('appears twice')
  expect((await f.read()).plan).toEqual(before.plan)
  const [a, b] = await Promise.all([
    f.owner.call('supervisor', args('append-a'), branchA),
    f.owner.call('supervisor', args('append-b'), branchB),
  ])
  const aSaved = a.plan.history.find((entry: { operationId: string }) => entry.operationId === 'append-a')
  const bSaved = b.plan.history.find((entry: { operationId: string }) => entry.operationId === 'append-b')
  const [first, second] = aSaved.createdTickets
  const [other] = bSaved.createdTickets
  expect(first.record).toMatchObject({ draftId: next.id, predecessors: [parent] })
  expect(second.record).toMatchObject({ draftId: later.id, predecessors: [first.hash] })
  expect(other.hash).not.toBe(first.hash)
  expect(a.ticketLinks.some((url: string) => url.endsWith('#T-' + second.hash))).toBe(true)
  const current = await f.read()
  expect(current.plan.revision).toBe(before.plan.revision + 2)
  expect(current.plan.nodes[0]).toEqual(before.plan.nodes[0])
  expect(current.plan.reviews).toEqual(before.plan.reviews)
  expect(current.delegations).toEqual(before.delegations)
  expect(current.planState.nodes.map(({ id, state }: { id: string; state: string }) => [id, state])).toEqual(expect.arrayContaining([
    [parent, 'done'], [first.hash, 'ready'], [second.hash, 'waiting'], [other.hash, 'ready'],
  ]))
  const latest = aSaved.revision > bSaved.revision ? { operationId: 'append-a', input: branchA } : { operationId: 'append-b', input: branchB }
  const replay = await f.owner.call('supervisor', args(latest.operationId), latest.input)
  expect(replay.plan).toEqual(current.plan)
  expect((await f.owner.cli('supervisor', args(latest.operationId), { nodes: [{ ...next, title: 'Different original input' }] })).stderr)
    .toContain('already recorded with different content')
  const revisePlan = DemandStore.prototype.revisePlan
  let entered!: () => void, release!: () => void
  const atSave = new Promise<void>(resolve => { entered = resolve })
  const resumeSave = new Promise<void>(resolve => { release = resolve })
  const spy = vi.spyOn(DemandStore.prototype, 'revisePlan').mockImplementationOnce(async function (this: DemandStore, ...input) {
    entered()
    await resumeSave
    return revisePlan.apply(this, input)
  })
  const interrupted = f.owner.cli('supervisor', args('stale-supervisor'), branchA)
  try {
    await Promise.race([atSave, interrupted.then(result => { throw new Error(result.stderr || 'Append ended before saving') })])
    await f.owner.call(null, ['goal', 'update', '--goal', f.goalId, '--supervisor', 'worker-b'])
  } finally {
    release()
  }
  const refused = await interrupted
  spy.mockRestore()
  expect(refused.stderr).toContain('current Supervisor or a person')
  expect((await f.owner.call('worker-b', ['goal', 'plan', '--goal', f.goalId])).plan).toEqual(current.plan)
  expect(f.owner.native.stop).not.toHaveBeenCalled()
})

it('returns the original human confirmation and continuation instruction under the exact Goal', async () => {
  const f = await fixture()
  const confirmation = await f.owner.call(null, ['goal', 'confirm', '--goal', f.goalId, '--revision', '1', '--operation-id', 'human-confirm-and-continue',
    '--continue-with', '{"hostId":"local","agentSessionId":"supervisor"}'])
  const alignment = confirmation.goal.alignment
  expect(alignment).toMatchObject({ revision: 1, confirmedAt: expect.any(Number), confirmedBy: { kind: 'user', id: expect.any(String) } })
  expect((await f.owner.call(null, ['goal', 'inspect', '--goal', f.goalId])).goal.alignment).toEqual(alignment)
  const originalPlan = await f.read()
  expect(originalPlan.patrols).toHaveLength(1)
  expect(originalPlan.patrols[0]).toMatchObject({ purpose: 'confirmation', operationId: 'human-confirm-and-continue',
    requestedBy: alignment.confirmedBy, requestedAt: alignment.confirmedAt, alignment, executions: [] })
  const otherGoalId = (await f.owner.call(null, ['goal', 'create', '--title', 'Another Goal on the same Supervisor',
    '--supervisor', 'supervisor', '--assignees', '["supervisor"]', '--operation-id', 'create-other-goal', '--risk', 'low', '--confirm', 'user'])).goal.id
  expect((await f.owner.call(null, ['goal', 'plan', '--goal', otherGoalId])).patrols ?? []).toEqual([])
})

it('returns a human executor change and independent review with their original Ticket and attempt', async () => {
  const f = await fixture(), nodeId = f.node.id
  const assigned = await f.owner.call(null, ['goal', 'plan', 'assignment', '--input', '-'], {
    goalId: f.goalId, nodeId, expectedRevision: 1, operationId: 'human-assignment',
    assignment: { kind: 'assign', executor: { hostId: 'local', agentSessionId: 'worker-b' } },
  })
  const assignment = assigned.plan.history.at(-1)
  expect(assignment).toMatchObject({ operationId: 'human-assignment', revisedAt: expect.any(Number),
    author: { kind: 'user', id: expect.any(String) }, change: { nodeId, assignment: { kind: 'assign', executor: { agentSessionId: 'worker-b', hostId: 'local' } } } })
  expect(assigned.delegations).toEqual([])
  await f.owner.call('supervisor', ['goal', 'delegate', '--input', '-'], { goalId: f.goalId, intent: {
    operationId: 'assigned-attempt', sourceMessageId: 'assigned-source', threadId: 'assigned-thread', hostId: 'local',
    ownerAgentSessionId: 'supervisor', ownerRunId: 'run-supervisor', workerAgentSessionId: 'worker-b', workerRunId: 'run-worker-b',
    text: f.node.outcome, alignmentRevision: 1, criterionIds: ['original'], planNodeId: nodeId,
  } })
  const report = await f.owner.call('worker-b', ['goal', 'report', '--input', '-'], { goalId: f.goalId, operationId: 'assigned-attempt', report: {
    operationId: 'report-assigned', replyMessageId: 'reply-assigned', authorAgentSessionId: 'worker-b', grounding: { alignmentRevision: 1,
      summary: 'The new executor reported', checks: [{ criterionId: 'original', outcome: 'met', evidence: ['proof:assigned'], note: '' }] },
  } })
  await f.owner.call(null, ['goal', 'plan', 'review', '--input', '-'], { goalId: f.goalId, review: {
    operationId: 'human-review', nodeId, delegationOperationId: 'assigned-attempt', deliveryHash: report.delegations[0].report.delivery.hash,
    verdict: 'pass', note: '', check: { command: f.node.check, result: 'Passed', evidence: ['proof:assigned'] },
  } })
  const read = await f.read()
  expect(read.plan.history.find((entry: { operationId: string }) => entry.operationId === assignment.operationId)).toEqual(assignment)
  expect(read.plan.reviews).toMatchObject([{ operationId: 'human-review', nodeId, delegationOperationId: 'assigned-attempt',
    reviewedAt: expect.any(Number), reviewer: assignment.author, completion: { record: { kind: 'completed', ticketId: nodeId, attemptId: 'assigned-attempt' } } }])
  expect(read.planState.nodes[0].state).toBe('done')
  expect(f.owner.native.stop).not.toHaveBeenCalled()
})

const resultEvidence = (attempt: string) => ['checks/' + attempt + '.log']
async function deliverPlanResult(owner: Awaited<ReturnType<typeof fixture>>['owner'], goalId: string,
  target: Awaited<ReturnType<typeof fixture>>['node'], attempt: string, alignmentRevision: number, outcome: 'gap' | 'met', verdict: 'pass' | 'changes',
  evidence = resultEvidence(attempt), threadId = attempt + '-thread', priorDeliveryHash?: string) {
  await owner.call('supervisor', ['goal', 'delegate', '--input', '-'], { goalId, intent: {
    operationId: attempt, sourceMessageId: attempt + '-source', threadId, hostId: 'local',
    ownerAgentSessionId: 'supervisor', ownerRunId: 'run-supervisor', workerAgentSessionId: 'worker-a', workerRunId: 'run-worker-a',
    text: target.outcome, alignmentRevision, criterionIds: target.criterionIds, planNodeId: target.id,
  } })
  const replyMessageId = attempt + '-reply'
  const reported = await owner.call('worker-a', ['goal', 'report', '--input', '-'], { goalId, operationId: attempt, report: {
    operationId: attempt + '-report', replyMessageId, authorAgentSessionId: 'worker-a',
    grounding: { alignmentRevision, summary: attempt, checks: target.criterionIds.map(criterionId =>
      ({ criterionId, outcome, evidence, note: outcome === 'gap' ? attempt + ' found a remaining problem' : '' })) },
  } })
  const deliveryHash = reported.delegations.find((value: { operationId: string }) => value.operationId === attempt).report.delivery.hash
  await owner.call('supervisor', ['goal', 'collect', '--input', '-'], { goalId, operationId: attempt,
    collection: { operationId: attempt + '-collection', replyMessageId } })
  const args = ['goal', 'plan', 'review', '--input', '-']
  const review = {
    operationId: attempt + '-review', nodeId: target.id, delegationOperationId: attempt, deliveryHash, verdict,
    check: { command: target.check, result: 'Reviewed this delivery', evidence: resultEvidence(attempt) },
    note: verdict === 'changes' ? 'Resolve the reported gap' : '',
  }
  if (priorDeliveryHash) {
    const refused = await owner.cli('reviewer', args, { goalId, review: {
      ...review, operationId: attempt + '-wrong-review', deliveryHash: priorDeliveryHash,
    } })
    expect(refused.stderr).toContain('review must name the exact original Ticket delivery hash')
  }
  return owner.call('reviewer', args, { goalId, review })
}

it('reconciles existing delivery on its original Ticket while an independent attempt is blocked', async () => {
  const { owner, goalId, node, read } = await fixture()
  const skill = await owner.cli('supervisor', ['goal', '--skill'])
  expect(skill.stdout).toContain('Reconcile existing work')
  expect(skill.stdout).toContain('Put the exact artifact or commit, original check and result')
  await owner.call('supervisor', ['goal', 'confirm', '--goal', goalId, '--revision', '1'])
  const updated = await owner.call('supervisor', ['goal', 'plan', 'revise', '--input', '-'], {
    goalId, revision: { operationId: 'separate-blocker', expectedRevision: 1, alignmentRevision: 1,
      nodes: [node, { ...node, id: 'live-check', title: 'Verify live delivery', executor: { hostId: 'local', agentSessionId: 'worker-b' } }] },
  })
  const blocked = updated.plan.nodes[1]
  const frontier = await read()
  expect(frontier.planState.nodes.map((item: { state: string; attempts: number }) => [item.state, item.attempts]))
    .toEqual([['ready', 0], ['ready', 0]])
  expect(frontier.delegations).toEqual([])

  await owner.call('supervisor', ['goal', 'delegate', '--input', '-'], { goalId, intent: {
    operationId: 'live-attempt', sourceMessageId: 'live-source', threadId: 'live-thread', hostId: 'local',
    ownerAgentSessionId: 'supervisor', ownerRunId: 'run-supervisor', workerAgentSessionId: 'worker-b', workerRunId: 'run-worker-b',
    text: 'Verify live delivery', alignmentRevision: 1, criterionIds: blocked.criterionIds, planNodeId: blocked.id,
  } })
  await owner.call('worker-b', ['agent', 'send', '--input', '-'], {
    target: { kind: 'agent-session', agentSessionId: 'supervisor', hostId: 'local' }, expectedRun: { runId: 'run-supervisor' },
    replyTo: 'live-source', threadId: 'live-thread', correlationId: 'live-source',
    operationId: 'live-escalation', messageId: 'live-escalation-reply',
    text: 'The test recipient is unavailable. Live verification is blocked.',
  })
  await owner.call('worker-b', ['message', 'dispatch', 'report', '--source-message', 'live-source', '--reply-message', 'live-escalation-reply', '--kind', 'escalation'])

  const revision = '0123456789abcdef0123456789abcdef01234567'
  const originalCheck = 'checks/existing-delivery.log'
  const thread = 'existing-delivery-thread'
  const task = { ...node, outcome: `Verify the existing delivery at commit ${revision}; original result is in ${originalCheck}.` }
  const first = await deliverPlanResult(owner, goalId, task, 'existing-delivery', 1, 'gap', 'changes', [`git:${revision}`, originalCheck], thread)
  const original = first.delegations[1].report
  expect(first.planState.nodes[0].state).toBe('changes')
  expect(first.delegations[1].text).toContain(task.outcome)
  expect(original.grounding.checks[0].evidence).toEqual([`git:${revision}`, originalCheck])
  const latest = await deliverPlanResult(owner, goalId, task, 'verified-delivery', 1, 'met', 'pass',
    [`git:${revision}`, originalCheck, 'checks/verified-delivery.log'], thread, original.delivery.hash)
  expect(latest.planState).toMatchObject({ done: 1, total: 2, nodes: [{ state: 'done', attempts: 2 }, { state: 'working', attempts: 1 }] })
  expect(latest.delegations[1].report).toEqual(original)
  expect(latest.delegations[2]).toMatchObject({ planNodeId: node.id, threadId: thread,
    report: { operationId: 'verified-delivery-report', replyMessageId: 'verified-delivery-reply' },
    collection: { replyMessageId: 'verified-delivery-reply' } })
  const exact = latest.delegations[2].report.delivery.hash
  expect(exact).not.toBe(original.delivery.hash)
  expect(latest.plan.reviews[1]).toMatchObject({ deliveryHash: exact, reviewer: { id: 'reviewer' },
    completion: { record: { ticketId: node.id, attemptId: 'verified-delivery' } } })
  const observed = await owner.call('supervisor', ['goal', 'delegations', '--goal', goalId])
  expect(observed.observations.find((item: { operationId: string }) => item.operationId === 'live-attempt').communication.dispatch.events)
    .toContainEqual(expect.objectContaining({ kind: 'escalation', replyMessageId: 'live-escalation-reply' }))
  expect(latest.goalState.status).toBe('in_progress')
  expect(latest.grounding?.acceptedAt ?? null).toBeNull()
})

it('reads current result evidence from reviewed Ticket attempts through the Goal CLI and Host', async () => {
  const { owner, goalId, node, read } = await fixture()
  const inspect = () => owner.call(null, ['goal', 'inspect', '--goal', goalId])
  const evidence = resultEvidence
  const deliver = deliverPlanResult.bind(undefined, owner, goalId)
  const originalGap = await deliver(node, 'first-gap', 1, 'gap', 'changes')
  expect(originalGap.grounding.checks[0]).toMatchObject({ outcome: 'gap', evidence: evidence('first-gap') })
  const responsibility = async () => (await owner.call(null, ['goal', 'delegations', '--goal', goalId])).responsibility.executions
  expect(await responsibility()).toMatchObject([{ execution: { operationId: 'first-gap' }, phase: 'rework', alert: null }])
  const reworked = await deliver(node, 'current-rework', 1, 'met', 'pass')
  expect(reworked.grounding.checks[0]).toMatchObject({ outcome: 'met', evidence: evidence('current-rework') })
  expect(await responsibility()).toMatchObject([
    { execution: { operationId: 'first-gap' }, phase: 'closed', alert: null },
    { execution: { operationId: 'current-rework' }, phase: 'closed', alert: null },
  ])

  const reviseAlignment = (text: string, summary: string) => owner.call(null, ['goal', 'update', '--goal', goalId, '--alignment',
    JSON.stringify({ summary, criteria: [{ id: 'original', text }], openQuestions: [] })])
  await reviseAlignment('The original criterion remains independently checkable.', 'Expanded explanation of the same criterion')
  await owner.call('supervisor', ['goal', 'confirm', '--goal', goalId, '--revision', '2'])
  const stable = await read()
  expect(stable.grounding).toMatchObject({ alignmentRevision: 2, acceptedAt: null, checks: [{ outcome: 'met', evidence: evidence('current-rework') }] })
  expect((await inspect()).goal.grounding).toEqual(stable.grounding)

  const append = async (operationId: string, additions: (typeof node)[]) => {
    const result = await owner.call('supervisor', ['goal', 'plan', 'append', '--goal', goalId, '--alignment-revision', '2',
      '--operation-id', operationId, '--runtime', stable.address.runtimeId, '--namespace', stable.address.namespace, '--input', '-'], { nodes: additions })
    return result.plan.nodes.slice(-additions.length) as (typeof node)[]
  }
  const accept = (submissionId: string, ...flags: string[]) => ['goal', 'accept', '--goal', goalId, '--revision', '2', '--submission', submissionId, ...flags]
  const [audit] = await append('append-audit', [{ ...node, id: 'audit', title: 'Audit original result' }])
  const open = await read()
  expect(open.grounding.checks[0].outcome).toBe('unknown')
  expect((await owner.cli(null, accept(stable.grounding.submissionId))).stderr).toContain('results changed')
  const audited = await deliver(audit!, 'signed-audit-gap', 2, 'gap', 'pass')
  expect(audited.grounding.checks[0].outcome).toBe('gap')
  const [independent, repair] = await append('append-resolution', [
    { ...node, id: 'independent', title: 'Independent branch' },
    { ...node, id: 'repair', title: 'Repair audited gap', dependsOn: [audit!.id] },
  ])
  await deliver(independent!, 'independent-gap', 2, 'gap', 'pass')
  const current = await deliver(repair!, 'audit-repair', 2, 'met', 'pass')
  expect(current.grounding.checks[0]).toMatchObject({ outcome: 'gap',
    evidence: [...evidence('current-rework'), ...evidence('independent-gap'), ...evidence('audit-repair')] })
  expect(current.grounding.checks[0].note).toContain('independent-gap-reply')
  expect(current.grounding.checks[0].note).not.toContain('signed-audit-gap-reply')
  expect(current.delegations.filter((attempt: { report?: unknown }) => attempt.report).map(({ operationId }: { operationId: string }) => operationId))
    .toEqual(['first-gap', 'current-rework', 'signed-audit-gap', 'independent-gap', 'audit-repair'])
  expect(current.plan.reviews).toHaveLength(5)
  expect((await inspect()).goal.grounding).toEqual(current.grounding)
  expect((await owner.rpc.call('goal.ls', { goalId })).goals[0]?.grounding).toEqual(current.grounding)
  expect((await owner.cli(null, accept(current.grounding.submissionId))).stderr).toContain('remaining gaps')
  const accepted = await owner.call(null, accept(current.grounding.submissionId, '--accept-gaps'))
  expect(accepted.receipt).toMatchObject({ submissionId: current.grounding.submissionId, acceptedWithGaps: true })
  await append('append-after-acceptance', [{ ...node, id: 'after-acceptance', title: 'Follow-up' }])
  expect((await read()).grounding).toEqual(accepted.goal.grounding)

  await reviseAlignment('The current criterion changed.', 'Different success criterion')
  expect((await read()).grounding.checks[0]).toMatchObject({ outcome: 'unknown', evidence: [] })
})

it('retains an unaccepted Done result without a Goal plan', async () => {
  const { owner } = await fixture()
  const { goal } = await owner.call(null, ['goal', 'create', '--title', 'Original historical Goal', '--status', 'done',
    '--risk', 'low', '--confirm', 'user', '--operation-id', 'create-unplanned'])
  const criterion = { id: 'original', text: 'Check the original result' }
  await owner.call(null, ['goal', 'update', '--goal', goal.id, '--alignment', JSON.stringify({ summary: 'Historical execution', criteria: [criterion], openQuestions: [] })])
  const proposal = { alignmentRevision: 1, summary: 'Original result report', checks: [{ criterionId: criterion.id,
    outcome: 'met', evidence: ['checks/historical.log'], note: 'Historical artifact passed' }] }
  const updated = await owner.call(null, ['goal', 'update', '--goal', goal.id, '--grounding', JSON.stringify(proposal)])
  const inspected = await owner.call(null, ['goal', 'inspect', '--goal', goal.id])
  expect(inspected.goal).toMatchObject({ status: 'done', grounding: { ...proposal, acceptedAt: null } })
  expect(inspected.goal.plan).toBeUndefined()
  expect((await owner.call(null, ['goal', 'plan', '--goal', goal.id])).grounding).toEqual(updated.goal.grounding)
})

it('keeps independent Goal and PMO results in the exact current submission through the CLI', async () => {
  const { owner, goalId, node, read } = await fixture()
  await owner.call('supervisor', ['goal', 'confirm', '--goal', goalId, '--revision', '1'])
  const reviewed = await deliverPlanResult(owner, goalId, node, 'verified-ticket', 1, 'met', 'pass')
  const accept = (id: string, ...flags: string[]) => ['goal', 'accept', '--goal', goalId, '--revision', '1', '--submission', id, ...flags]
  const update = (grounding: unknown) => owner.call(null, ['goal', 'update', '--goal', goalId, '--grounding', JSON.stringify(grounding)])
  const goalReport = (label: string, outcome: 'met' | 'gap', evidence = resultEvidence(label)) => ({
    alignmentRevision: 1, summary: label, checks: [{ criterionId: 'original', outcome, evidence, note: outcome === 'gap' ? label + ' remains open' : '' }],
  })
  const before = reviewed.grounding
  const direct = (await update(goalReport('independent-direct', 'gap'))).goal.grounding
  expect(direct.checks).toMatchObject([{ outcome: 'gap', evidence: [...resultEvidence('verified-ticket'), ...resultEvidence('independent-direct')] }])
  expect((await owner.rpc.call('goal.ls', { goalId })).goals[0]?.grounding).toEqual(direct)
  expect((await owner.cli(null, accept(before.submissionId))).stderr).toContain('results changed')
  expect((await owner.cli(null, accept(direct.submissionId))).stderr).toContain('remaining gaps')
  const unsupported = (await update(goalReport('unsupported-gap', 'gap', []))).goal.grounding
  expect(unsupported.checks[0].outcome).toBe('unknown')
  expect((await owner.cli(null, accept(unsupported.submissionId, '--accept-gaps'))).stderr).toContain('unknown')
  const current = (await update(goalReport('independent-direct', 'gap'))).goal.grounding

  const operationId = 'original-unreported-execution'
  await owner.call('supervisor', ['goal', 'delegate', '--input', '-'], { goalId, intent: {
    operationId, sourceMessageId: operationId + '-source', threadId: operationId + '-thread', hostId: 'local',
    ownerAgentSessionId: 'supervisor', ownerRunId: 'run-supervisor', workerAgentSessionId: 'worker-b', workerRunId: 'run-worker-b',
    text: 'Check the independent original Goal result', alignmentRevision: 1, criterionIds: ['original'],
  } })
  const execution = { kind: 'delegation', operationId, hostId: 'local', agentSessionId: 'worker-b', runId: 'run-worker-b' }
  const work = () => owner.call('supervisor', ['goal', 'delegations', '--goal', goalId])
  const scope = (await work()).responsibility.scope
  expect(JSON.parse(scope).grounding).toBe(current.submissionId)
  const reviewProgress = { operationId: 'manager-current-result', expectedScope: scope, execution, phase: 'review',
    summary: 'Manager checked this exact Goal result', evidence: resultEvidence('independent-direct'), nextAction: 'Review the exact evidence' }
  const progressArgs = ['goal', 'progress', '--input', '-']
  const staleProgress = await owner.cli('supervisor', progressArgs, { goalId, progress: { ...reviewProgress, groundingSubmissionId: before.submissionId } })
  expect(staleProgress.stderr).toContain('current result explicitly associated')
  await owner.call('supervisor', progressArgs, { goalId, progress: { ...reviewProgress, groundingSubmissionId: current.submissionId } })

  const patrolId = 'original-current-inspection'
  const requested = await owner.call(null, ['goal', 'patrol', '--goal', goalId, '--operation-id', patrolId])
  const patrol = requested.patrols.find((item: { operationId: string }) => item.operationId === patrolId)
  const frozen = JSON.parse(patrol.context)
  expect(frozen.groundingSubmissionId).toBe(current.submissionId)
  expect(JSON.parse(patrol.expectedScope).grounding).toBe(current.submissionId)
  const pmoReport = goalReport('independent-pmo', 'gap')
  const finished = await owner.call('supervisor', ['goal', 'patrol', 'report', '--input', '-'], { goalId, patrolOperationId: patrolId, report: {
    operationId: 'original-inspection-report', summary: 'Actual PMO inspection', grounding: pmoReport,
    progress: [{ ...reviewProgress, operationId: 'pmo-result-association', expectedScope: patrol.expectedScope, evidence: resultEvidence('independent-pmo') }],
    nextOwner: { kind: 'human', agentSessionId: null, action: 'Read the original independent inspection' },
  } })
  const pmo = finished.grounding
  expect(pmo.checks).toMatchObject([{ outcome: 'gap', evidence: [...resultEvidence('verified-ticket'), ...resultEvidence('independent-pmo')] }])
  expect(finished.progressUpdates.find((item: { operationId: string }) => item.operationId === 'pmo-result-association'))
    .toMatchObject({ managerVerified: true, groundingSubmissionId: pmo.submissionId })
  expect(finished.patrols.find((item: { operationId: string }) => item.operationId === patrolId))
    .toMatchObject({ context: patrol.context, expectedScope: patrol.expectedScope, report: { applied: true, grounding: pmoReport } })
  expect((await read()).grounding).toEqual(pmo)
  const inspected = await owner.call(null, ['goal', 'inspect', '--goal', goalId])
  expect(inspected.goal.grounding).toEqual(pmo)
  expect((await owner.cli(null, accept(pmo.submissionId))).stderr).toContain('remaining gaps')
  const accepted = await owner.call(null, accept(pmo.submissionId, '--accept-gaps'))
  expect(accepted.receipt).toMatchObject({ submissionId: pmo.submissionId, acceptedWithGaps: true })
  expect((await update(pmoReport)).goal.grounding).toEqual(accepted.goal.grounding)

  await owner.call('supervisor', ['goal', 'plan', 'append', '--goal', goalId, '--alignment-revision', '1', '--operation-id', 'append-unverified',
    '--runtime', reviewed.address.runtimeId, '--namespace', reviewed.address.namespace, '--input', '-'], {
    nodes: [{ ...node, id: 'unverified', title: 'Independent work still needs review' }],
  })
  const extended = (await owner.call(null, ['goal', 'inspect', '--goal', goalId])).goal
  expect(extended.acceptedResults).toContainEqual(accepted.goal.grounding)
  expect(extended.grounding).toMatchObject({ acceptedAt: null, checks: [{ outcome: 'unknown' }] })
  expect((await read()).grounding).toEqual(extended.grounding)
  const pending = (await update(goalReport('positive-goal-report', 'met'))).goal.grounding
  expect(pending.checks[0]).toMatchObject({ outcome: 'unknown', evidence: expect.arrayContaining(resultEvidence('positive-goal-report')) })
  expect((await owner.cli(null, accept(pending.submissionId, '--accept-gaps'))).stderr).toContain('unknown')

  const lateId = 'inspection-before-plan-change'
  const lateRequest = await owner.call(null, ['goal', 'patrol', '--goal', goalId, '--operation-id', lateId])
  const late = lateRequest.patrols.find((item: { operationId: string }) => item.operationId === lateId)
  const newer = await owner.call('supervisor', ['goal', 'plan', 'append', '--goal', goalId, '--alignment-revision', '1', '--operation-id', 'append-during-inspection',
    '--runtime', reviewed.address.runtimeId, '--namespace', reviewed.address.namespace, '--input', '-'], {
    nodes: [{ ...node, id: 'added-during-inspection', title: 'Added during original inspection' }],
  })
  expect(newer.grounding.submissionId).not.toBe(pending.submissionId)
  const lateResult = await owner.call('supervisor', ['goal', 'patrol', 'report', '--input', '-'], { goalId, patrolOperationId: lateId, report: {
    operationId: 'late-inspection-report', summary: 'The original inspection finished after a plan change',
    grounding: goalReport('late-pmo', 'met'), progress: [],
    nextOwner: { kind: 'human', agentSessionId: null, action: 'Read the retained original inspection' },
  } })
  expect(lateResult.grounding).toEqual(newer.grounding)
  expect(lateResult.patrols.find((item: { operationId: string }) => item.operationId === lateId))
    .toMatchObject({ context: late.context, expectedScope: late.expectedScope, report: { applied: false, grounding: goalReport('late-pmo', 'met') } })
})

import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { openDemandStore } from '../src/demand-store.js'
import type { Demand, DemandAgentReference, UpdateDemandInput } from '../src/demand-types.js'
import { goalClosureBasis } from '../src/goal-grounding.js'
import { currentGoalConfirmationNotice, demandPatrolScope, goalAdvancementAuthority, type DemandPatrolPreparation } from '../src/goal-patrol.js'
import { demandRelationKey, projectDemandRelations } from '../src/relations.js'
import { parseGoalDecisionAction, parseGoalDecisionRequests, pendingGoalDecision } from '../src/goals.js'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
})

const manager = { kind: 'agent', id: 'manager', hostId: 'home', runtimeId: 'runtime' } as const
const human = { kind: 'user', id: 'person' } as const
const question = (goal: Demand) => ({
  kind: 'ask' as const, basis: goalClosureBasis(goal), question: 'Which output should be kept?', context: 'Two verified outputs differ.',
  options: [{ id: 'one', label: 'Keep the first', consequence: 'Preserve the original layout.' },
    { id: 'two', label: 'Use the second', consequence: 'Fit more lines.' }], recommendedId: 'one'
})
const answer = { kind: 'answer', decisionId: 'ask', optionId: 'two' } as const
const withdraw = { kind: 'withdraw', decisionId: 'ask' } as const
const target = { hostId: manager.hostId, runtimeId: manager.runtimeId, agentSessionId: manager.id, runId: 'run', providerId: 'tool', workspacePath: '/work' }
const attempt = { operationId: 'input', actionOperationId: 'deliver', intentId: 'intent', agentMuxNote: 'A decision is recorded.', target }

async function fixture(supervisorSessionId: DemandAgentReference = manager.id) {
  const root = await fs.mkdtemp(join(tmpdir(), 'goal-decision-')); roots.push(root)
  const store = openDemandStore({ root })
  const { demand: goal } = await store.create({ title: 'A result', status: 'in_progress', supervisorSessionId, assigneeSessionIds: [supervisorSessionId, 'other'] })
  const ask = question(goal), id = goal.id
  const start = () => store.decideGoal(id, 'ask', ask, manager, goal.updatedAt)
  const read = async () => (await openDemandStore({ root }).get(id))!
  return { root, store, goal, id, ask, start, read }
}

it('requires distinct actionable choices, an exact question and the authenticated roles, even without an alignment', async () => {
  const { store, goal, id, ask, start, read } = await fixture()
  for (const patch of [{ context: ' ' }, { question: '' }, { options: ask.options.slice(1) }, { recommendedId: 'absent' },
    { options: [ask.options[0], { ...ask.options[1], id: 'one' }] }, { options: [ask.options[0], { ...ask.options[1], label: 'Keep the first ' }] },
    { options: [ask.options[0], { ...ask.options[1], consequence: '' }] }, { askedBy: manager }])
    expect(() => parseGoalDecisionAction({ ...ask, ...patch })).toThrow()
  expect(() => parseGoalDecisionAction({ ...answer, confirmed: true })).toThrow()
  await expect(store.update(id, { decisionRequests: [] } as UpdateDemandInput)).rejects.toThrow()
  await expect(store.decideGoal(id, 'ask', ask, human, goal.updatedAt)).rejects.toThrow()
  await expect(store.decideGoal(id, 'ask', ask, { ...manager, id: 'other' }, goal.updatedAt)).rejects.toThrow()
  await expect(store.decideGoal(id, 'ask', { ...ask, basis: 'wrong' }, manager, goal.updatedAt)).rejects.toThrow()
  await expect(store.decideGoal(id, 'ask', ask, manager, goal.updatedAt - 1)).rejects.toThrow()
  const { demand } = await start(), version = demand.updatedAt
  expect(pendingGoalDecision(await read())).toMatchObject({ id: 'ask', question: ask.question, askedBy: { agentSessionId: manager.id, hostId: 'home', runtimeId: 'runtime' } })
  const key = demandRelationKey('home', manager.id), relations = projectDemandRelations([demand])
  expect(relations.qualified.get(key)).toMatchObject([{ goalId: id, roles: [{ kind: 'supervisor', source: { kind: 'decision', id: 'ask' } }] }])
  expect(relations.qualified.has(demandRelationKey('other', manager.id))).toBe(false)
  await expect(store.decideGoal(id, 'duplicate', ask, manager, version)).rejects.toThrow()
  await expect(store.decideGoal(id, 'answer', answer, manager, version)).rejects.toThrow()
  await expect(store.decideGoal(id, 'answer', { ...answer, optionId: 'three' }, human, version)).rejects.toThrow()
  await expect(store.decideGoal(id, 'answer', { ...answer, decisionId: 'previous' }, human, version)).rejects.toThrow()
  await expect(store.decideGoal(id, 'withdraw', withdraw, { ...manager, runtimeId: 'other' }, version)).rejects.toThrow()
  await expect(store.decideGoal(id, 'withdraw', withdraw, human, version)).rejects.toThrow()
  expect(await read()).toEqual(demand)
  const done = (await store.decideGoal(id, 'withdraw', withdraw, manager, version)).demand
  expect(done.decisionRequests?.[0]?.resolution).toMatchObject({ kind: 'withdraw', operationId: 'withdraw' })
  expect(done.patrols).toBeUndefined()
  expect(projectDemandRelations([done]).qualified.has(key)).toBe(false)
  const next = (await store.decideGoal(id, 'next', ask, manager, done.updatedAt)).demand
  await expect(store.decideGoal(id, 'late', answer, human, next.updatedAt)).rejects.toThrow()
  expect((await store.decideGoal(id, 'withdraw', withdraw, manager, version)).replayed).toBe(true)
  expect(pendingGoalDecision(await read())?.id).toBe('next')
})

it('commits one answer and one exact notification under contention and replays immutable operations after handoff', async () => {
  const { root, store, goal, id, ask, start, read } = await fixture()
  await start()
  const { demand: current } = await store.addActivity(id, { kind: 'note', message: 'Unrelated work', actorId: 'other' })
  expect(pendingGoalDecision(await read())?.id).toBe('ask')
  const results = await Promise.allSettled(['one', 'two'].map(optionId => openDemandStore({ root }).decideGoal(
    id, 'choose-' + optionId, { ...answer, optionId }, human, current.updatedAt)))
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  const win = results[0]!.status === 'fulfilled' ? 'one' : 'two'
  const op = 'choose-' + win, chosen = { ...answer, optionId: win }, resolved = await read()
  expect(pendingGoalDecision(resolved)).toBeUndefined()
  expect(resolved.decisionRequests?.[0]?.resolution).toMatchObject({ kind: 'answer', optionId: win, operationId: op, by: human })
  expect(resolved.patrols).toMatchObject([{ purpose: 'decision', operationId: op, expectedScope: demandPatrolScope(resolved, 'decision'),
    context: JSON.stringify({ goalId: id, decisionId: 'ask', optionId: win, operationId: op }), requestedBy: human,
    supervisorAgentSessionId: manager.id, recipientHostId: manager.hostId, attempts: [], executions: [] }])
  expect(resolved.status).toBe(goal.status)
  expect(resolved.alignment).toBeUndefined()
  expect(currentGoalConfirmationNotice(resolved)).toBeUndefined()
  expect(goalAdvancementAuthority(resolved)).toBeUndefined()
  const moved = (await store.update(id, { supervisorSessionId: 'other' })).demand
  const writes = vi.spyOn(fs, 'rename')
  expect((await store.decideGoal(id, 'ask', ask, manager, goal.updatedAt)).replayed).toBe(true)
  expect((await store.decideGoal(id, op, chosen, human, current.updatedAt)).replayed).toBe(true)
  await expect(store.decideGoal(id, 'ask', { ...ask, context: 'changed' }, manager, moved.updatedAt)).rejects.toThrow()
  await expect(store.decideGoal(id, 'ask', ask, { ...manager, hostId: 'other' }, moved.updatedAt)).rejects.toThrow()
  await expect(store.decideGoal(id, op, chosen, { ...human, id: 'other' }, moved.updatedAt)).rejects.toThrow()
  await expect(store.decideGoal(id, op, { ...answer, optionId: win === 'two' ? 'one' : 'two' }, human, moved.updatedAt)).rejects.toThrow()
  expect(writes).not.toHaveBeenCalled()
  expect(await read()).toEqual(moved)
})

it('keeps the exact question pending when saving the answer fails and refuses forged notices or input', async () => {
  const { store, id, start, read } = await fixture()
  const { demand } = await start()
  vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('injected write failure'))
  await expect(store.decideGoal(id, 'answer', answer, human, demand.updatedAt)).rejects.toThrow()
  expect(await read()).toEqual(demand)
  const decided = (await store.decideGoal(id, 'answer', answer, { kind: 'device', id: 'desk' }, demand.updatedAt)).demand
  await expect(store.preparePatrol(id, { ...decided.patrols![0], operationId: 'fabricated' } as DemandPatrolPreparation)).rejects.toThrow()
  for (const override of [{ hostId: 'other' }, { runtimeId: 'other' }, { agentSessionId: 'other' }])
    await expect(store.continuePatrol(id, 'answer', null, { ...attempt, target: { ...target, ...override } })).rejects.toThrow()
  await expect(store.continuePatrol(id, 'answer', null, { ...attempt, attemptedAt: 1 })).rejects.toThrow()
  expect((await read()).patrols![0]!.attempts).toHaveLength(0)
  await store.continuePatrol(id, 'answer', null, attempt)
  await expect(store.recordPatrolReport(id, 'answer', { operationId: 'report', summary: 'done', progress: [],
    nextOwner: { kind: 'human', agentSessionId: null, action: 'accept' } }, { agentSessionId: manager.id, runId: 'run' }, new Map())).rejects.toThrow()
  await store.markPatrolAttempt(id, 'answer', 'input')
  expect((await read()).patrols![0]!.attempts[0]?.attemptedAt).toBeGreaterThan(0)
  expect((await store.markPatrolAttempt(id, 'answer', 'input')).replayed).toBe(true)
  const history = decided.decisionRequests!
  expect(() => parseGoalDecisionRequests([...history, ...history])).toThrow()
  expect(() => parseGoalDecisionRequests([{ ...history[0], resolution: { ...history[0]?.resolution, by: manager } }])).toThrow()
  decided.patrols![0]!.recipientHostId = 'redirected'
  const snapshot = JSON.parse(await fs.readFile(store.storePath, 'utf8'))
  await fs.writeFile(store.storePath, JSON.stringify({ ...snapshot, demands: [decided] }))
  await expect(read()).rejects.toMatchObject({ code: 'INVALID_SNAPSHOT' })
})

const transitions: Array<[string, UpdateDemandInput, UpdateDemandInput]> = [
  ['handoff', { supervisorSessionId: 'other' }, { supervisorSessionId: manager.id }],
  ['work edit', { description: 'Different work' }, { description: '' }],
  ['cancel and reopen', { status: 'cancelled' }, { status: 'in_progress' }],
  ['close and reopen', { status: 'done' }, { status: 'in_progress' }]
]
it.each(transitions)('never revives an old question or an undelivered answer after %s', async (_, away, back) => {
  const { store, id, start, read, ask } = await fixture()
  await start()
  const closed = (await store.update(id, away)).demand
  expect(closed.decisionRequests?.at(-1)?.resolution?.kind).toBe('stale')
  await expect(store.decideGoal(id, 'stale', answer, human, closed.updatedAt)).rejects.toThrow()
  const reopened = (await store.update(id, back)).demand
  await expect(store.decideGoal(id, 'late', answer, human, reopened.updatedAt)).rejects.toThrow()
  expect((await start()).replayed).toBe(true)
  expect(pendingGoalDecision(await read())).toBeUndefined()
  const request = (await store.decideGoal(id, 'ask2', { ...ask, basis: goalClosureBasis(reopened) }, manager, reopened.updatedAt)).demand
  const choice = { ...answer, decisionId: 'ask2' }
  await store.decideGoal(id, 'answer', choice, human, request.updatedAt)
  await store.continuePatrol(id, 'answer', null, attempt)
  await store.update(id, away)
  await store.update(id, back)
  const history = await read()
  expect(history.decisionRequests?.at(-1)?.resolution).toMatchObject({ kind: 'answer', operationId: 'answer', supersededAt: expect.any(Number) })
  expect(demandPatrolScope(history, 'decision')).toBe('')
  await expect(store.markPatrolAttempt(id, 'answer', 'input')).rejects.toThrow()
  await expect(store.continuePatrol(id, 'answer', 'input', { ...attempt, actionOperationId: 'next', operationId: 'next-input' })).rejects.toThrow()
  expect((await store.decideGoal(id, 'answer', choice, human, request.updatedAt)).replayed).toBe(true)
  expect(await read()).toEqual(history)
})

it('retains source-qualified authority without redirecting its notification to a same-named bare Session', async () => {
  const ref = { kind: 'space-member', source: { runtimeId: 'origin', spaceId: 'space', regionId: 'region',
    admission: { kind: 'creation', operationId: 'admit' } }, execution: { runtimeId: manager.runtimeId, agentSessionId: manager.id } } as const
  const { store, id, goal, start, read, ask } = await fixture(ref)
  await expect(store.decideGoal(id, 'ask', ask, { ...manager, runtimeId: 'other' }, goal.updatedAt)).rejects.toThrow()
  const { demand } = await start()
  await store.decideGoal(id, 'answer', answer, human, demand.updatedAt)
  await expect(store.continuePatrol(id, 'answer', null, attempt)).rejects.toThrow()
  const next = { ...ref, source: { ...ref.source, regionId: 'another' } }
  await store.update(id, { assigneeSessionIds: [ref, next], supervisorSessionId: next })
  expect((await read()).decisionRequests?.[0]?.resolution).toMatchObject({ kind: 'answer', supersededAt: expect.any(Number) })
})

it('bounds hot list reads and incremental decision metadata as unrelated question history grows', async () => {
  const measurements = []
  for (const count of [1, 16]) {
    const started = performance.now()
    const { store, id, ask, read, goal, root } = await fixture()
    let current = goal
    const archive = 'Original unrelated trade-off. '.repeat(240)
    for (let index = 0; index < count; index++) {
      const decisionId = 'old-' + index
      const { demand } = await store.decideGoal(id, decisionId, { ...ask, context: archive }, manager, current.updatedAt)
      current = (await store.decideGoal(id, 'resolved-' + index, { ...answer, decisionId }, human, demand.updatedAt)).demand
    }
    const { demand } = await store.decideGoal(id, 'ask', ask, manager, current.updatedAt)
    const before = (await fs.stat(store.storePath)).size
    const cold = openDemandStore({ root }), reads = vi.spyOn(fs, 'readFile'), writes = vi.spyOn(fs, 'rename')
    const initial = (await cold.get(id, { activity: 'latest' }))!
    expect(reads).toHaveBeenCalledOnce()
    expect(initial.decisionRequests).toHaveLength(1)
    expect(initial.patrols).toHaveLength(0)
    reads.mockClear()
    const stringify = vi.spyOn(JSON, 'stringify')
    const point = await cold.get(id, { activity: 'latest' })
    const [listed] = await cold.list({ activity: 'latest' })
    const serial = stringify.mock.results.flatMap(r => r.type === 'return' && typeof r.value === 'string' ? [r.value] : [])
    stringify.mockRestore()
    expect(serial.length).toBeGreaterThan(0)
    expect(serial.some(value => value.includes(archive))).toBe(false)
    const summaryBytes = serial.reduce((sum, text) => sum + Buffer.byteLength(text), 0)
    expect(listed).toEqual(point)
    expect(pendingGoalDecision(listed!)?.id).toBe('ask')
    expect(reads).not.toHaveBeenCalled()
    expect(writes).not.toHaveBeenCalled()
    const recorded = await cold.decideGoal(id, 'answer', answer, human, demand.updatedAt)
    const after = (await fs.stat(store.storePath)).size
    expect(reads).not.toHaveBeenCalled()
    expect(writes).toHaveBeenCalledOnce()
    expect(after).toBeGreaterThan(before)
    const updated = await cold.get(id, { activity: 'latest' })
    expect(reads).toHaveBeenCalledOnce()
    expect(updated?.decisionRequests).toMatchObject([{ id: 'ask', resolution: { operationId: 'answer' } }])
    expect(updated?.patrols).toMatchObject([{ operationId: 'answer' }])
    const replay = await cold.decideGoal(id, 'answer', answer, human, demand.updatedAt)
    expect(replay.replayed).toBe(true)
    expect(replay.revision).toBe(recorded.revision)
    expect(writes).toHaveBeenCalledOnce()
    expect(reads).toHaveBeenCalledOnce()
    const reopened = await read()
    expect(reopened.decisionRequests).toHaveLength(count + 1)
    expect(reopened.patrols).toHaveLength(count + 1)
    expect(reopened.decisionRequests?.[0]?.context).toBe(archive)
    expect(reopened).toEqual(recorded.demand)
    measurements.push({ count, summaryBytes, before, after, metadataBytes: after - before, writes: writes.mock.calls.length,
      elapsedMs: Math.round(performance.now() - started) })
    vi.restoreAllMocks()
  }
  expect(measurements).toHaveLength(2)
  const [small, large] = measurements
  expect(large!.before).toBeGreaterThan(small!.before * 8)
  expect(large!.summaryBytes).toEqual(small!.summaryBytes)
  expect(large!.metadataBytes).toEqual(small!.metadataBytes)
  if (process.env.AGENTMUX_DECISION_COST_EVIDENCE)
    await fs.writeFile(process.env.AGENTMUX_DECISION_COST_EVIDENCE, JSON.stringify(measurements, null, 2) + '\n')
})

it('recovers an unknown commit on reopen without replaying the same operation on another Goal or a newer question', async () => {
  const { store, id, start, read, ask } = await fixture()
  const { demand } = await start()
  const rename = fs.rename.bind(fs)
  const replacements = vi.spyOn(fs, 'rename').mockImplementationOnce(async (from, to) => {
    await rename(from, to)
    throw new Error('Lost the receipt after replacing the original file')
  })
  await expect(store.decideGoal(id, 'unknown', answer, human, demand.updatedAt)).rejects.toMatchObject({ code: 'WRITE_FAILED' })
  const recovered = await read()
  expect(recovered.patrols).toMatchObject([{ operationId: 'unknown' }])
  expect((await store.decideGoal(id, 'unknown', answer, human, demand.updatedAt)).replayed).toBe(true)
  expect(replacements).toHaveBeenCalledOnce()
  replacements.mockRestore()
  const { demand: next } = await store.decideGoal(id, 'next-question', ask, manager, recovered.updatedAt)
  expect((await store.decideGoal(id, 'unknown', answer, human, demand.updatedAt)).replayed).toBe(true)
  await expect(store.continuePatrol(id, 'unknown', null, attempt)).rejects.toThrow()
  expect(await read()).toEqual(next)
  const { demand: other } = await store.create({ title: 'Another Goal', assigneeSessionIds: [manager.id], supervisorSessionId: manager.id })
  for (const op of ['ask', 'unknown']) await expect(store.decideGoal(other.id, op, question(other), manager, other.updatedAt)).rejects.toThrow()
  expect((await store.get(other.id))?.decisionRequests).toBeUndefined()
})

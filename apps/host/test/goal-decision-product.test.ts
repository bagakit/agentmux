import { afterEach, expect, it, vi } from 'vitest'
import { resolve } from 'node:path'
import { crossHostOwner, type CrossHostCleanup } from './helpers/goal-cross-host-fixture.js'

const cleanup: CrossHostCleanup = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('binds one human choice to the original Supervisor across CLI, Host restart, input and replay', async () => {
  vi.stubEnv('NODE_OPTIONS', [process.env.NODE_OPTIONS, '--import ' + resolve('apps/host/test/goal-planning-discussion-node-loader.mjs')].filter(Boolean).join(' '))
  const f = await crossHostOwner(cleanup, 'goal-human-choice', ['supervisor', 'other'])
  const { goal } = await f.call(null, ['goal', 'create', '--title', 'Keep the workspace intact', '--status', 'in_progress',
    '--assignees', '["supervisor","other"]', '--supervisor', 'supervisor', '--risk', 'low', '--confirm', 'user'])
  const decisionId = 'choose-maintenance', operationId = 'save-handover'
  const args = (op: string) => ['goal', 'decision', '--goal', goal.id, '--operation-id', op, '--input', '-']
  const ask = { kind: 'ask', basis: goal.closureBasis, question: 'Who should maintain the remaining checks?',
    context: 'The original repair passed. The review is still open.', recommendedId: 'handover', options: [
      { id: 'handover', label: 'Handover', consequence: 'The reviewer follows the remaining checks.' },
      { id: 'stay', label: 'Keep working', consequence: 'The Supervisor takes the next check.' }] }
  for (const actor of [null, 'other']) expect((await f.cli(actor, args(decisionId), ask)).stderr).toContain('CONTROL_PERMISSION_DENIED')
  const asked = await f.call('supervisor', args(decisionId), ask)
  expect(asked.receipt).toMatchObject({ goalId: goal.id, operationId: decisionId, decisionId })
  expect(asked.goal.decisionRequests).toMatchObject([{ id: decisionId, askedBy: { agentSessionId: 'supervisor', hostId: 'local', runtimeId: f.identity.runtimeId } }])
  expect((await f.call('supervisor', args(decisionId), ask)).goal.decisionRequests).toEqual(asked.goal.decisionRequests)
  const answer = { kind: 'answer', decisionId, optionId: 'handover' }
  expect((await f.cli('supervisor', args(operationId), answer)).stderr).toContain('CONTROL_PERMISSION_DENIED')
  await f.stop()
  await f.start()
  const inspect = ['goal', 'inspect', '--goal', goal.id]
  expect((await f.call(null, [...inspect, '--latest-activity'])).goal.decisionRequests).toEqual(asked.goal.decisionRequests)
  const pending = await f.rpc!.call('goal.delegations', { goalId: goal.id })
  expect(pending.goalState?.decisionRequests).toEqual(asked.goal.decisionRequests)
  const current = (await f.original.store.readMetadata('supervisor'))!, now = Date.now()
  await f.original.store.compareAndSwapMetadata(current, { ...current, semanticStatus: { state: 'done', source: 'native-hook', observedAt: now,
    stateEnteredAt: now, nativeTurnId: 'decision-ready' }, updatedAt: now })
  await (f.client() as unknown as { registry: { load(host: string): Promise<void> } }).registry.load('local')
  vi.spyOn((f.client() as unknown as { screenEvidence: { wait(): Promise<number> } }).screenEvidence, 'wait').mockResolvedValue(0)
  const saved = await f.call(null, args(operationId), answer)
  expect(saved.receipt).toMatchObject({ goalId: goal.id, operationId, decisionId })
  expect(saved.goal).toMatchObject({ status: goal.status, decisionRequests: [{ id: decisionId, resolution: { kind: 'answer', operationId, optionId: 'handover', by: { kind: 'user' } } }] })
  expect((await f.call(null, args(operationId), answer)).receipt).toEqual(saved.receipt)
  expect((await f.cli(null, args(operationId), { ...answer, optionId: 'stay' })).code).toBe(1)
  await vi.waitFor(async () => {
    const observed = await f.rpc!.call('goal.delegations', { goalId: goal.id })
    expect(observed.goalState?.decisionRequests).toEqual(saved.goal.decisionRequests)
    expect(observed.patrolObservations).toContainEqual(expect.objectContaining({ operationId, state: 'delivered' }))
  }, { timeout: 12_000, interval: 250 })
  const latest = (await f.call(null, inspect)).goal
  expect(latest.patrols).toMatchObject([{ purpose: 'decision', operationId, supervisorAgentSessionId: 'supervisor', attempts: [{ agentMuxNote: expect.stringContaining('handover') }] }])
  const attempt = latest.patrols[0].attempts[0]
  const input = await f.client().inspectAgentPromptSubmission({ kind: 'prompt', agentSessionId: 'supervisor',
    expectedRun: { runId: 'run-supervisor' }, submissionId: attempt.operationId })
  expect(input?.admission).toMatchObject({ acknowledged: true, inputKey: { agentSessionId: 'supervisor', expectedRun: { runId: 'run-supervisor' }, submissionId: attempt.operationId } })
  expect(latest.grounding).toEqual(goal.grounding)
  expect(latest.status).toBe(goal.status)
}, 120_000)

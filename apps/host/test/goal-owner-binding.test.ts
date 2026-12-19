import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AgentMuxRpcService } from '@agentmux/core'
import { goalClosureBasis } from '@agentmux/demand'
import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { createHostGoals } from '../src/goals.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const release of cleanup.splice(0).reverse()) await release() })
const goalId = 'same-id'
const context = { principal: { kind: 'user' as const, id: 'person' } }
const action = { kind: 'answer' as const, decisionId: 'question', optionId: 'keep' }

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'goal-binding-'))
  const configurationPath = join(root, 'configuration.json')
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  await writeFile(configurationPath, '{}')
  const runtimeId = 'same-runtime'
  const host = createHostGoals({ configurationPath, projects: async () => [],
    runtime: () => ({ client: {}, ownerIdentity: () => ({ runtimeId }) }) as never,
    coreCall: async () => { throw Error('No Agent input is required.') } })
  cleanup.push(() => host.dispose())
  const rpc = new AgentMuxRpcService({ coreClients: () => [], goalControl: host.execute })
  await seedStoredDemand(host.demands, { id: goalId, title: 'Same goal', status: 'in_progress',
    sessionIds: ['supervisor'], assigneeSessionIds: ['supervisor'], supervisorSessionId: 'supervisor' })
  const goal = (await host.demands.get(goalId))!
  await host.demands.decideGoal(goalId, action.decisionId, { kind: 'ask', basis: goalClosureBasis(goal),
    question: 'Keep the previous result?', context: 'Choose the scope of review.', recommendedId: 'keep', options: [
      { id: 'keep', label: 'Keep', consequence: 'Read the current result.' },
      { id: 'replace', label: 'Replace', consequence: 'Request a new review.' }] },
    { kind: 'agent', id: 'supervisor', hostId: 'local', runtimeId }, goal.updatedAt)
  const { goal: current } = await rpc.call('goal.inspect', { goalId }, context)
  return { rpc, store: host.demands, owner: { runtimeId, namespace: current!.address!.namespace } }
}

it.each(['inspect', 'decision', 'delete'] as const)('checks the owner before goal.%s on a matching ID in another library', async operation => {
  const original = await fixture(), other = await fixture()
  expect(other.owner.namespace).not.toBe(original.owner.namespace)
  const before = await other.store.snapshot()
  for (const expectedOwner of [original.owner, { ...other.owner, runtimeId: 'another-runtime' }]) {
    const target = { goalId, expectedOwner }
    const result = operation === 'inspect' ? other.rpc.call('goal.inspect', target, context)
      : operation === 'decision' ? other.rpc.call('goal.decision', { ...target, action, operationId: 'answer' }, context)
      : other.rpc.call('goal.delete', { ...target, confirmation: 'delete' }, context)
    const failure = await result.catch(error => error)
    expect(await other.store.snapshot()).toEqual(before)
    expect(failure).toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT', controlFailure: { disposition: 'not_applied' } })
  }
})

it('reads, answers and deletes when the original Goal owner matches', async () => {
  const original = await fixture()
  const target = { goalId, expectedOwner: original.owner }
  await expect(original.rpc.call('goal.delete', { ...target, expectedOwner: { ...original.owner, namespace: '' }, confirmation: 'delete' }, context))
    .rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  const saved = await original.rpc.call('goal.decision', { ...target, action, operationId: 'answer' }, context)
  expect(saved.receipt).toMatchObject({ goalId, operationId: 'answer' })
  expect((await original.rpc.call('goal.inspect', target, context)).goal?.decisionRequests?.[0]?.resolution).toMatchObject({ optionId: 'keep' })
  await original.rpc.call('goal.delete', { ...target, confirmation: 'delete' }, context)
  expect(await original.store.get(goalId)).toBeNull()
})

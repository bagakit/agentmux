import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AgentMuxCreationAuthority, verifyGoalPlanProof } from '../src/agent-creation-authority.js'
import { parseGoalPlanPeerRequest, type GoalPlanPeerRequest } from '../src/goal-plan-proof.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of cleanup.splice(0)) await close() })

const active = { method: 'goal.plan.active', params: { view: 'claimable' } } satisfies GoalPlanPeerRequest
const expectedOwner = { runtimeId: 'goal-owner', namespace: 'goal-store' }
const claim = { method: 'goal.plan.claim', params: {
  goalId: 'goal', nodeId: 'work', operationId: 'claim-work', claimToken: 'original-token', expectedOwner
} } satisfies GoalPlanPeerRequest

async function fixture() {
  const owner = await rpcOwnerFixture(['worker'], undefined, undefined, root => ({
    creationAuthority: new AgentMuxCreationAuthority({ stateDirectory: join(root, 'source'), runtimeId: 'worker-runtime' })
  }))
  cleanup.push(owner.close)
  const target = await new AgentMuxCreationAuthority({ stateDirectory: join(owner.root, 'target'), runtimeId: expectedOwner.runtimeId }).identity()
  const source = await owner.client.agentCreationAuthority()
  const input = { caller: owner.credentials, expectedRun: owner.client.agentSession('worker').run, target, ownerInstanceId: 'original-owner' }
  return { client: owner.client, source, input }
}

it('attests only the original local Agent and Run and sends no credential to the receiving Core', async () => {
  const { client, input, source } = await fixture()
  const proof = await client.attestGoalPlanCall({ ...input, request: active })
  expect(verifyGoalPlanProof(proof, active, input.target, input.ownerInstanceId)).toMatchObject({
    source, target: input.target, agentSessionId: 'worker', runId: input.expectedRun.runId, method: active.method
  })
  expect(JSON.stringify(proof)).not.toContain(input.caller.capability)
  await expect(client.attestGoalPlanCall({ ...input, request: active, caller: { ...input.caller, capability: 'incorrect' } })).rejects.toThrow()
  await expect(client.attestGoalPlanCall({ ...input, request: active, expectedRun: { runId: 'old-run' } })).rejects.toThrow()
  await expect(client.attestGoalPlanCall({ ...input, request: active, target: source })).rejects.toThrow()
  expect(() => verifyGoalPlanProof(proof, { ...active, params: { view: 'manage' } }, input.target, input.ownerInstanceId)).toThrow()
})

it('binds the exact claim, Session, Run, target key, store and owner instance to the original signature', async () => {
  const { client, input, source } = await fixture()
  const proof = await client.attestGoalPlanCall({ ...input, request: claim })
  const { target, ownerInstanceId } = input
  expect(verifyGoalPlanProof(proof, claim, target, ownerInstanceId)).toEqual(proof)
  expect(() => verifyGoalPlanProof(proof, claim, target, 'restarted-owner')).toThrow()
  expect(() => verifyGoalPlanProof(proof, claim, { ...source, runtimeId: target.runtimeId }, ownerInstanceId)).toThrow()
  expect(() => verifyGoalPlanProof(proof, active, target, ownerInstanceId)).toThrow()
  for (const change of [{ operationId: 'other' }, { goalId: 'other' }, { nodeId: 'other' }, { claimToken: 'other' },
    { expectedOwner: { ...expectedOwner, namespace: 'other' } }]) {
    expect(() => verifyGoalPlanProof(proof, { ...claim, params: { ...claim.params, ...change } }, target, ownerInstanceId)).toThrow()
  }
  for (const change of [{ runId: 'other' }, { agentSessionId: 'other' }, { source: { ...source, runtimeId: 'other' } },
    { purpose: 'agent-message' }, { signature: 'A'.repeat(86) }, { caller: input.caller }]) {
    expect(() => verifyGoalPlanProof({ ...proof, ...change }, claim, target, ownerInstanceId)).toThrow()
  }
})

it('rejects a second route, caller injection, unsupported operations and an unbound claim', () => {
  const { expectedOwner: _removed, ...unbound } = claim.params
  for (const invalid of [{ ...claim, params: unbound }, { ...claim, params: { ...claim.params, hostId: 'another-hop' } },
    { ...active, params: { ...active.params, hostId: 'local' } }, { ...active, method: 'goal.plan.assignment' },
    { ...active, caller: { agentSessionId: 'other' } }]) expect(() => parseGoalPlanPeerRequest(invalid)).toThrow()
})

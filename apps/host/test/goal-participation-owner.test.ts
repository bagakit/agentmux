import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { nonSessionCreation } from './helpers/non-session-creation.js'
import { afterEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDemandStore } from '@agentmux/demand'
import { AgentMuxRpcService } from '@agentmux/core'
import { deriveObjectId } from '@agentmux/core/object-id'
import { createHostGoals } from '../src/goals.js'
import { createGoalParticipationOwner } from '../src/goal-participation-owner.js'
import { goalPmoOperation } from '../src/goal-pmo-origin.js'
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const dispose of cleanup.splice(0)) await dispose() })
async function fixture(callerAgentSessionId?: string) {
  const root = await mkdtemp(join(tmpdir(), 'goal-participation-')); cleanup.push(() => rm(root, { recursive: true, force: true }))
  const demands = openDemandStore({ root })
  const intent = { goalId: 'original-goal', creationOperationId: 'original-goal-creation' }, operationId = await goalPmoOperation(intent, 'create')
  const goal = await seedStoredDemand(demands, { id: 'original-goal', title: 'Original Goal' }, { operationId: 'original-goal-creation', discussionOperationId: operationId, creationOrigin: { requesterAsSupervisor: true } })
  await demands.prepareDiscussion(intent.goalId, operationId, { requestOperationId: 'original-discussion', mode: 'grill', executorId: 'codex',
    spaceId: 'original-space', zoneId: 'original-zone', agentMuxNote: 'Original context.', prompt: 'Original request',
    ...(callerAgentSessionId ? { callerAgentSessionId } : {}) }, goal.demand.updatedAt)
  const input = { ...intent, hostId: 'original-host', agentSessionId: 'original-session', expectedRun: { runId: 'original-run' }, operationId, evidence: 'creation-input' as const }
  const creation = { createOperationId: operationId, createdRun: input.expectedRun, initialPrompt: 'confirmed' as const }
  let promptReceipt: unknown, originalMessage: unknown, role = true, beforeSource: (() => Promise<void>) | undefined
  const client = { inspectAgentCreation: async (): Promise<import('@agentmux/core').AgentMuxAgentCreationInspection> => ({ kind: 'agent', providerId: 'codex', executorId: 'codex', hostId: input.hostId, retiredRuns: [], createdAt: 1, updatedAt: 1, agentSessionId: input.agentSessionId, workspacePath: root, run: { runId: 'later-run' }, creation }),
    inspectAgentPromptSubmission: async () => promptReceipt, readMessage: async () => originalMessage, authorizeAgentCaller: async () => ({ agentSessionId: input.agentSessionId }) }
  const owner = createGoalParticipationOwner({ demands, client: () => client as never, discussion: async () => role, activeContinuation: async () => false,
    source: async (hostId, agentSessionId) => { await beforeSource?.(); return { kind: 'discussion', hostId, agentSessionId, entryPoint: 'original-source' } } })
  return { demands, owner, input, creation, client, setMessage: (value: unknown) => { originalMessage = value }, role: (value: boolean) => { role = value }, setReceipt: (value: unknown) => { promptReceipt = value }, beforeSource: (value: () => Promise<void>) => { beforeSource = value } }
}
const context = { principal: { kind: 'user' as const, id: 'original-user' } }
it('public Goal writes commit routing with the edit and preserve the original decision on retry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'goal-create-')), configurationPath = join(root, 'configuration.json')
  await fs.writeFile(configurationPath, '{}')
  const readAgentInputEpoch = vi.fn(async () => 'original-cut')
  const owner = createHostGoals({ configurationPath, projects: async () => [],
    runtime: () => ({ client: { readAgentInputEpoch }, ownerIdentity: () => ({ runtimeId: 'original-runtime' }) }) as never,
    coreCall: async () => { throw Error('Goal creation must not dispatch work.') } })
  cleanup.push(() => owner.dispose(), () => rm(root, { recursive: true, force: true }))
  const rpc = new AgentMuxRpcService({ coreClients: () => [], goalControl: owner.execute })
  const store = owner.demands
  await store.create({ title: 'Unrelated', description: 'x'.repeat(64 * 1024) })
  const before = (await fs.stat(store.storePath)).size
  const changes = vi.fn(), writes: number[] = [], syncs: string[] = []
  store.subscribe(changes)
  const open = fs.open.bind(fs)
  vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args), path = String(args[0])
    if (path.startsWith(store.storePath)) {
      const write = handle.writeFile.bind(handle)
      vi.spyOn(handle, 'writeFile').mockImplementation(async (data, options) => {
        await write(data, options)
        if (typeof data !== 'string') throw Error('Expected UTF-8 snapshot')
        writes.push(Buffer.byteLength(data))
      })
    }
    if (path.startsWith(store.storePath) || path === store.root) {
      const sync = handle.sync.bind(handle)
      vi.spyOn(handle, 'sync').mockImplementation(async () => { await sync(); syncs.push(path === store.root ? 'directory' : path === store.storePath ? 'original' : 'replacement') })
    }
    return handle
  })
  const input = { title: 'A routed Goal', operationId: 'original-create', risk: 'low', confirmation: 'user' } as const
  await expect(rpc.call('goal.create', { ...input, confirmation: 'pending' }, context)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  await expect(rpc.call('goal.create', input, { ...context, assertCurrent() {
    if (readAgentInputEpoch.mock.calls.length) throw Error('Creation permission revoked during preparation')
  } })).rejects.toThrow('Creation permission revoked')
  expect(writes).toEqual([])
  const created = await rpc.call('goal.create', input, context)
  const size = (await fs.stat(store.storePath)).size
  expect(writes).toEqual([size])
  expect(size - before).toBeLessThan(2048)
  expect(syncs).toEqual(['replacement', 'directory'])
  expect(created.receipt).toEqual({ goalId: created.goal.id, createdAt: created.goal.createdAt })
  const decision = { id: 'routing:original-create', question: input.title, decision: '(unassigned)', rationale: 'Explicit routing decision', actorId: null }
  expect(created.goal.decisions).toMatchObject([decision])
  expect(changes.mock.calls[0]![0].demands.at(-1).decisions).toEqual(created.goal.decisions)
  const reopened = await openDemandStore({ root: store.root }).snapshot()
  expect(reopened).toMatchObject({ revision: 2, demands: [{ title: 'Unrelated' }, { id: created.goal.id, decisions: [decision] }] })
  expect(await rpc.call('goal.create', input, context)).toEqual(created)
  await expect(rpc.call('goal.create', { ...input, decision: { input: 'Changed routing', risk: 'low', confirmation: 'user',
    candidates: [], selectedProjectId: null, wikiVersion: null } }, context)).rejects.toThrow('different content or author')
  expect(writes).toEqual([size])
  expect(syncs).toEqual(['replacement', 'directory', 'original', 'directory'])
  expect(changes).toHaveBeenCalledTimes(1)
  expect(await openDemandStore({ root: store.root }).snapshot()).toEqual(reopened)
  expect((await fs.readdir(store.root)).sort()).toEqual(['store.json', 'store.lock'])
  const edit = { goalId: created.goal.id, operationId: 'original-update', expectedUpdatedAt: created.goal.updatedAt,
    patch: { description: 'Updated' }, decision: { input: 'Updated routing', risk: 'low' as const, confirmation: 'user' as const, candidates: [], selectedProjectId: null, wikiVersion: null } }
  const updated = await rpc.call('goal.update', edit, context)
  expect(updated.goal.decisions).toMatchObject([decision, { ...decision, id: 'routing:original-update', question: 'Updated routing' }])
  expect(writes).toEqual([size, (await fs.stat(store.storePath)).size])
  expect(changes).toHaveBeenCalledTimes(2)
  expect(changes.mock.calls[1]![0].demands.at(-1)).toMatchObject({ description: 'Updated', decisions: updated.goal.decisions })
  const committed = await openDemandStore({ root: store.root }).snapshot()
  await expect(rpc.call('goal.update', { ...edit, patch: { description: 'Should not stick' }, expectedUpdatedAt: updated.goal.updatedAt,
    decision: { ...edit.decision, input: 'Contradiction' } }, context)).rejects.toThrow('different content or author')
  expect(await openDemandStore({ root: store.root }).snapshot()).toEqual(committed)
  const append = { goalId: created.goal.id, operationId: 'decision-only', patch: {}, decision: edit.decision }
  const guarded = { ...append, expectedUpdatedAt: updated.goal.updatedAt }
  const added = await rpc.call('goal.update', guarded, context)
  expect(await rpc.call('goal.update', guarded, context)).toEqual(added)
  await expect(rpc.call('goal.update', { ...guarded, operationId: 'another-decision' }, context)).rejects.toThrow('Goal changed')
  expect(writes).toHaveLength(3)
  expect(changes).toHaveBeenCalledTimes(3)

  const rename = { ...append, operationId: 'routed-rename', patch: { title: 'Revised' } }
  const renamed = await rpc.call('goal.update', rename, context)
  expect(renamed.goal.decisions?.at(-1)).toMatchObject({ id: 'routing:routed-rename' })
  expect(await rpc.call('goal.update', rename, context)).toEqual(renamed)
  await expect(rpc.call('goal.update', { ...rename, decision: { ...edit.decision, input: 'Another' } }, context))
    .rejects.toThrow('different content or author')
  expect(writes).toHaveLength(4)
  expect(changes).toHaveBeenCalledTimes(4)

  const activityLog = (await store.get(created.goal.id))!.activities.map(row => `${row.kind}: ${row.message}`)
  const board = { ...append, operationId: 'board', patch: { activityLog: [...activityLog, 'Ready'] } }
  const published = await rpc.call('goal.update', board, context)
  expect(published.goal.decisions?.at(-1)).toMatchObject({ id: 'routing:board' })
  expect((await store.get(created.goal.id))!.activities.at(-1)).toMatchObject({ message: 'Ready', operationId: 'board:activity:0' })
  await expect(rpc.call('goal.update', { ...board, operationId: 'overwrite', patch: { activityLog: [] } }, context))
    .rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
})

it('public Goal retries can fill a missing routing decision only for the original user or Agent source', async () => {
  const core = await rpcOwnerFixture(['original-author'])
  const configurationPath = join(core.root, 'configuration.json')
  await fs.writeFile(configurationPath, '{}')
  const owner = createHostGoals({ configurationPath, projects: async () => [],
    runtime: () => ({ client: core.client, ownerIdentity: () => ({ runtimeId: 'original-runtime' }) }) as never,
    coreCall: async () => { throw Error('Goal creation must not dispatch work.') } })
  cleanup.push(() => owner.dispose(), core.close)
  const rpc = new AgentMuxRpcService({ coreClients: core.coreClients, goalControl: owner.execute })
  const agent = { caller: core.credentials }
  for (const actorId of [null, core.credentials.agentSessionId]) {
    const goalId = actorId ? 'agent-goal' : 'user-goal'
    const input = { operationId: 'create-' + goalId, title: 'Original request', risk: 'low', confirmation: 'user' } as const
    const discussionOperationId = await goalPmoOperation({ goalId, creationOperationId: input.operationId }, 'create')
    const prior = await seedStoredDemand(owner.demands, { id: goalId, title: input.title }, {
      operationId: input.operationId, discussionOperationId, creationOrigin: { requesterAsSupervisor: false },
      ...(actorId ? { participation: { kind: 'create', agentSessionId: actorId, hostId: 'local', entryPoint: 'goal.create' } } : {}),
    })
    const original = actorId ? agent : context
    await expect(rpc.call('goal.create', input, actorId ? context : agent)).rejects.toThrow('another author')
    expect((await owner.demands.snapshot()).revision).toBe(prior.revision)
    const saved = await rpc.call('goal.create', input, original)
    expect(saved.goal).toMatchObject({ id: goalId, participations: prior.demand.participations,
      decisions: [{ id: 'routing:' + input.operationId, actorId }] })
    expect(await rpc.call('goal.create', input, original)).toEqual(saved)
    expect((await openDemandStore({ root: owner.demands.root }).snapshot()).revision).toBe(prior.revision + 1)
  }
})

it('confirms only the retained creation Run and preserves the same original creation source on repeat', async () => {
  const f = await fixture(), confirmed = await f.owner.confirm(f.input, context)
  expect(confirmed).toMatchObject({ operationId: f.input.operationId, diskDurability: 'confirmed', goal: { id: f.input.goalId, supervisorSessionId: f.input.agentSessionId } })
  expect(confirmed.goal.participations).toHaveLength(1)
  const saved = await f.demands.snapshot()
  expect(await f.owner.confirm(f.input, context)).toEqual(confirmed)
  // Once the requester is known, a repeated discussion confirms just the input.
  const { creationOperationId: _creation, ...discussion } = f.input
  expect(await f.owner.confirm(discussion, context)).toEqual(confirmed)
  expect(await f.demands.snapshot()).toEqual(saved)
  await expect(f.owner.confirm({ ...f.input, expectedRun: { runId: 'later-run' } }, context)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
})
it('does not infer a creation Run when Core has not retained its original provenance', async () => {
  const f = await fixture(); delete (f.creation as { createdRun?: unknown }).createdRun
  await expect(f.owner.confirm(f.input, context)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect((await f.demands.get(f.input.goalId))!.participations).toEqual([])
})
it.each(['prepared-agent-creation', 'closed-agent-creation'] as const)('keeps %s out of confirmed participation and retries the same source', async kind => {
  const f = await fixture(), original = await f.client.inspectAgentCreation(), before = await f.demands.get(f.input.goalId)
  if (original.kind !== 'agent') throw Error('Original fixture Session required')
  const pending = nonSessionCreation(kind, { ...f.input, workspacePath: original.workspacePath, createOperationId: f.input.operationId, runId: f.input.expectedRun.runId })
  // The controlled Core read has no committed Session, even when an original
  // creation input and a retained Runtime observation are both present.
  const input = f.input
  const inspect = vi.spyOn(f.client, 'inspectAgentCreation').mockImplementation(async () => pending)
  const outcome = await f.owner.confirm(input, context).then(result => ({ result }), error => ({ error }))
  expect(outcome).toMatchObject({ error: { code: 'CONTROL_UNAVAILABLE' } })
  expect(await f.demands.get(f.input.goalId)).toEqual(before)
  inspect.mockRestore()
  expect((await f.owner.confirm(input, context)).goal.participations).toHaveLength(1)
})

it('a derived PMO prompt key cannot establish provenance but can reconcile an already confirmed requester', async () => {
  const f = await fixture(), operationId = await goalPmoOperation(f.input, 'discussion')
  const input = { ...f.input, operationId, evidence: 'prompt-input' as const }
  const receipt = { agentSessionId: input.agentSessionId, run: input.expectedRun, admission: { submissionId: operationId, acknowledged: true,
    inputKey: { kind: 'prompt', agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, submissionId: operationId }, intent: { run: input.expectedRun } } }
  f.setReceipt({ ...receipt, admission: { ...receipt.admission, inputKey: { ...receipt.admission.inputKey, expectedRun: { runId: 'another-run' } } } })
  await expect(f.owner.confirm(input, context)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect((await f.demands.get(input.goalId))!.participations).toEqual([])
  f.setReceipt(receipt)
  const before = await f.demands.snapshot()
  await expect(f.owner.confirm(input, context)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(await f.demands.snapshot()).toEqual(before)
  const saved = await f.demands.resolveCreationOrigin(input.goalId, { creationOperationId: input.creationOperationId,
    source: { kind: 'discussion', hostId: input.hostId, agentSessionId: input.agentSessionId, entryPoint: 'original-source' },
    sourceOperationId: input.operationId }, { expectedUpdatedAt: before.demands[0]!.updatedAt, allowSupervisorDefault: true })
  expect((await f.owner.confirm(input, context)).goal.participations).toEqual(saved.demand.participations)
  expect((await f.demands.snapshot()).revision).toBe(saved.revision)
})
it('rejects another Agent caller and keeps the original Goal unchanged', async () => {
  const f = await fixture()
  await expect(f.owner.confirm(f.input, { caller: { agentSessionId: 'another-session', capability: 'another-capability' } })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect((await f.demands.get(f.input.goalId))!.participations).toEqual([])
})
it('rejects an acknowledged input borrowed by another Goal without consulting an execution endpoint', async () => {
  const original = await fixture(), { goalId, hostId, agentSessionId, expectedRun } = original.input
  const operationId = 'original-prompt', prompt = 'Inspect the original Goal', agentMuxNote = 'Original platform context'
  await seedStoredDemand(original.demands, { id: 'other-goal', title: 'Other Goal' })
  await original.demands.prepareDiscussionInput(goalId, { operationId, mode: 'grill', hostId, agentSessionId,
    runId: expectedRun.runId, afterSubmissionId: null, prompt, agentMuxNote })
  original.setReceipt({ agentSessionId, run: expectedRun, admission: { submissionId: operationId, acknowledged: true,
    inputKey: { kind: 'prompt', agentSessionId, expectedRun, submissionId: operationId },
    intent: { run: expectedRun, message: { userContent: prompt, systemContext: agentMuxNote, authorHuman: true } } } })
  const proof = { goalId, hostId, agentSessionId, expectedRun, operationId, evidence: 'prompt-input' as const }
  const before = await original.demands.snapshot()
  await expect(original.owner.confirm({ ...proof, goalId: 'other-goal' }, context)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(await original.demands.snapshot()).toEqual(before)
  const accepted = await original.owner.confirm(proof, context)
  expect(accepted.goal.participations).toMatchObject([{ hostId, agentSessionId, operationId }])
  expect(await original.owner.confirm(proof, context)).toEqual(accepted)
})
it('checks the original Goal version at the actual Store commit after asynchronous provenance work', async () => {
  const f = await fixture()
  f.beforeSource(async () => { await f.demands.update(f.input.goalId, { title: 'Later user edit' }) })
  await expect(f.owner.confirm(f.input, context)).rejects.toThrow('Goal changed')
  expect((await f.demands.get(f.input.goalId))!.participations).toEqual([])
})

it('the actual authenticated original creator records its child discussion without replacing a confirmed requester', async () => {
  const creator = { agentSessionId: 'original-parent', run: { runId: 'original-parent-run' } }
  const f = await fixture(creator.agentSessionId)
  const goal = (await f.demands.get(f.input.goalId))!
  await f.demands.resolveCreationOrigin(goal.id, { creationOperationId: goal.creationOrigin!.operationId, sourceOperationId: 'original-parent-input', source: { kind: 'create', agentSessionId: creator.agentSessionId, hostId: f.input.hostId, entryPoint: 'original-create' } }, { expectedUpdatedAt: (await f.demands.get(goal.id))!.updatedAt, allowSupervisorDefault: true })
  Object.assign(f.creation, { createdBy: { ...creator, owner: { kind: 'local' } } })
  f.client.authorizeAgentCaller = async () => creator
  const { creationOperationId: _origin, ...input } = f.input
  const context = { caller: { agentSessionId: creator.agentSessionId, capability: 'original-verified-capability' } }
  const confirmed = await f.owner.confirm(input, context)
  expect(confirmed.goal.supervisorSessionId).toBe(creator.agentSessionId)
  expect(confirmed.goal.creationOrigin!.requesterParticipationId).toBe((await f.demands.get(goal.id))!.creationOrigin!.requesterParticipationId)
  expect(confirmed.goal.participations).toHaveLength(2)
  f.client.authorizeAgentCaller = async () => ({ ...creator, run: { runId: 'later-parent-run' } })
  await expect(f.owner.confirm(input, context)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect((await f.demands.get(goal.id))!.participations).toHaveLength(2)
})

async function prepareAuthoredMessage(demands: ReturnType<typeof openDemandStore>, input: {
  goalId: string; hostId: string; agentSessionId: string; expectedRun: { runId: string }; operationId: string
}, callerAgentSessionId: string) {
  const body = 'Original discussion task'
  await demands.prepareDiscussionInput(input.goalId, { operationId: input.operationId, mode: 'grill', callerAgentSessionId,
    hostId: input.hostId, agentSessionId: input.agentSessionId, runId: input.expectedRun.runId, afterSubmissionId: null,
    prompt: 'Original clarification', agentMuxNote: body })
  return { body, messageId: deriveObjectId('goal-discussion-message', input.operationId),
    correlationId: deriveObjectId('goal-discussion-grill', input.goalId) }
}

it('an authored message needs both its original recipient role and exact native sender/Run receipt', async () => {
  const f = await fixture(), goal = (await f.demands.get(f.input.goalId))!, sender = { agentSessionId: 'actual-message-author', run: { runId: 'actual-author-run' } }
  const { creationOperationId: _origin, ...original } = f.input
  const input = { ...original, evidence: 'message-input' as const, operationId: 'original-authored-message' }
  f.client.authorizeAgentCaller = async () => sender
  const envelope = { ...await prepareAuthoredMessage(f.demands, input, sender.agentSessionId), operationId: input.operationId, sender: { kind: 'agent-session', agentSessionId: sender.agentSessionId }, senderSessionId: sender.agentSessionId, senderRunId: sender.run.runId,
    recipient: { kind: 'agent-session', agentSessionId: input.agentSessionId }, recipientSessionId: input.agentSessionId, recipientRunId: input.expectedRun.runId }
  const receipt = { agentSessionId: input.agentSessionId, run: input.expectedRun, admission: { submissionId: envelope.messageId, acknowledged: true,
    inputKey: { kind: 'message', agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, messageId: envelope.messageId }, intent: { run: input.expectedRun, message: { authorAgentSessionId: sender.agentSessionId } } } }
  f.setReceipt(receipt); f.setMessage({ envelope }); f.role(false)
  await expect(f.owner.confirm(input, context)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect((await f.demands.get(goal.id))!.participations).toEqual([])
  f.role(true); f.setMessage({ envelope: { ...envelope, senderRunId: 'another-author-run' } })
  const caller = { caller: { agentSessionId: sender.agentSessionId, capability: 'actual-author-capability' } }
  await expect(f.owner.confirm(input, caller)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  f.setMessage({ envelope })
  expect((await f.owner.confirm(input, caller)).goal.participations).toHaveLength(1)
})

it('a handed-off discussion records only its real new authored input without inventing creation provenance', async () => {
  const f = await fixture(), sender = { agentSessionId: 'actual-message-author', run: { runId: 'actual-author-run' } }
  await seedStoredDemand(f.demands, { id: 'original-saved-goal', title: 'An existing Goal' })
  const input = { goalId: 'original-saved-goal', hostId: f.input.hostId, agentSessionId: f.input.agentSessionId,
    expectedRun: f.input.expectedRun, evidence: 'message-input' as const, operationId: 'actual-new-message' }
  const caller = { caller: { agentSessionId: sender.agentSessionId, capability: 'actual-author-capability' } }
  f.client.authorizeAgentCaller = async () => sender
  const envelope = { ...await prepareAuthoredMessage(f.demands, input, sender.agentSessionId), operationId: input.operationId,
    sender: { kind: 'agent-session', agentSessionId: sender.agentSessionId }, senderSessionId: sender.agentSessionId, senderRunId: sender.run.runId,
    recipient: { kind: 'agent-session', agentSessionId: input.agentSessionId }, recipientSessionId: input.agentSessionId, recipientRunId: input.expectedRun.runId }
  f.setMessage({ envelope })
  await expect(f.owner.confirm(input, caller)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect((await f.demands.get(input.goalId))!.participations).toEqual([])
  f.setReceipt({ agentSessionId: input.agentSessionId, run: input.expectedRun, admission: { submissionId: envelope.messageId, acknowledged: true,
    inputKey: { kind: 'message', agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, messageId: envelope.messageId },
    intent: { run: input.expectedRun, message: { authorAgentSessionId: sender.agentSessionId } } } })
  const confirmed = await f.owner.confirm(input, caller)
  expect(confirmed.goal.participations).toHaveLength(1)
  expect(confirmed.goal).not.toHaveProperty('discussionOperationId')
  expect(confirmed.goal).not.toHaveProperty('creationOrigin')
  expect(confirmed.goal.supervisorSessionId).toBeNull()
  const before = await f.demands.snapshot()
  const borrowed = { ...input, goalId: f.input.goalId }
  await expect(f.owner.confirm(borrowed, caller)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  const unrelated = { ...envelope, messageId: 'ordinary-agent-message' }
  f.setMessage({ envelope: unrelated })
  f.setReceipt({ agentSessionId: input.agentSessionId, run: input.expectedRun, admission: { submissionId: unrelated.messageId, acknowledged: true,
    inputKey: { kind: 'message', agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, messageId: unrelated.messageId },
    intent: { run: input.expectedRun, message: { authorAgentSessionId: sender.agentSessionId } } } })
  await expect(f.owner.confirm(borrowed, caller)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(await f.demands.snapshot()).toEqual(before)
})

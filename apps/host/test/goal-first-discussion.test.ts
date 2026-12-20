import { goalRoleGuidance } from '@agentmux/core/goal-role-guidance'
import { getAmuxProtocolTemplate } from '@agentmux/core/amux-protocol'
import { deriveObjectId } from '@agentmux/core/object-id'
import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { afterEach, expect, it, vi } from 'vitest'
import { appendFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentMuxControlServer, AgentMuxError, AgentMuxSpatialStateStore, connectAgentMuxRpc, agentPromptCondition, type AgentMuxHeadlessRuntime } from '@agentmux/core'
import { createWorkspaceLayout, createWorkbenchViewLayout } from '@agentmux/core/spatial-layout'
import { injectedContextCore } from '../../desktop/test/helpers/injected-context-core.js'
import { createHostGoals } from '../src/goals.js'
import { createHostSpatialAgentControl } from '../src/spatial-agent-control.js'
import { ScratchTopics } from '../src/mote-resources.js'
import { SCRATCH_WORKSPACE_ID, PMO_TEAMS_TOPIC_ID } from '../src/mote-topic-model.js'
import { contributeGoalDiscussionBinding, goalDiscussionBindingKey, readGoalDiscussionBinding } from '../src/goal-discussion-bindings.js'
import { goalPmoOperation } from '../src/goal-pmo-origin.js'
import { fixtureHostExecutorOptions } from './helpers/configured-executor-owner.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })
async function fixture(options: { omitSpatialOwner?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'amx-first-discussion-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const coreRoot = join(root, 'core'), scratchRoot = join(root, 'scratch')
  await mkdir(coreRoot); await mkdir(scratchRoot)
  const configurationPath = join(root, 'configuration.json')
  const io = await injectedContextCore(coreRoot, undefined, fixtureHostExecutorOptions(() => configurationPath)); cleanup.push(io.dispose)
  vi.spyOn((io.core as unknown as { screenEvidence: { wait(): Promise<number> } }).screenEvidence, 'wait').mockResolvedValue(0)
  const workspace = { id: SCRATCH_WORKSPACE_ID, name: 'Original Mote', hostId: 'local', path: scratchRoot, kind: 'scratch' }
  const topic = await new ScratchTopics().ensure(workspace, PMO_TEAMS_TOPIC_ID)
  const config = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private' }], workspaces: [workspace],
    executors: { claude: { providerId: 'claude', label: 'Private original Agent', command: 'claude', args: [], env: {}, injectAgentMuxGuide: false },
      verifier: { providerId: 'claude', label: 'Private verifier', command: 'claude', args: [], env: {}, injectAgentMuxGuide: false } } }
  await writeFile(configurationPath, JSON.stringify(config))
  const primary = await io.core.createAgent({ agentSessionId: 'primary', providerId: 'claude', executorId: 'claude', workspacePath: topic.physicalDirectoryPath!, createOperationId: 'original-primary', injectAgentMuxGuide: false })
  const spatial = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  await spatial.commit({ expectedRevision: 0, graph: {
    spaces: [{ spaceId: 'space', kind: 'mote', topicId: PMO_TEAMS_TOPIC_ID, hostId: 'local', name: 'Original', directoryPath: topic.physicalDirectoryPath!, projectId: null }],
    zones: [{ zoneId: 'zone', kind: 'home', hostId: 'local', workspaceId: SCRATCH_WORKSPACE_ID, directoryPath: topic.physicalDirectoryPath!, branch: null }], bindings: [{ spaceId: 'space', zoneId: 'zone' }],
    tabs: [{ tabId: 'primary-tab', zoneId: 'zone', workspaceId: SCRATCH_WORKSPACE_ID, name: 'Original primary', regionIds: ['primary-region'] }],
    regions: [{ tabId: 'primary-tab', regionId: 'primary-region', kind: 'agent', agentSessionId: primary.agentSessionId, runId: primary.run.runId, execution: { hostId: 'local', cwd: primary.workspacePath } }],
    layouts: { [SCRATCH_WORKSPACE_ID]: createWorkspaceLayout('group', ['primary-tab']) }, tabLayouts: { 'primary-tab': createWorkbenchViewLayout('primary-region') }, resources: {}
  } })
  const { runtimeId } = await io.core.agentCreationAuthority()
  const runtime = () => ({ client: io.core, ownerIdentity: () => ({
    runtimeId, ownerInstanceId: 'private-goal-first-discussion-owner',
    processId: process.pid, protocolVersion: 2, availability: 'connected', ctxmux: null
  }) }) as AgentMuxHeadlessRuntime
  let server: AgentMuxControlServer
  const goals = createHostGoals({ configurationPath, ...(options.omitSpatialOwner ? {} : { spatial }), runtime, projects: async () => [], coreCall: async (_host, method, params, context) => server.callRpc(method, params, context) })
  cleanup.push(() => goals.dispose())
  server = new AgentMuxControlServer({ socketPath: join(root, 'rpc.sock'), coreClients: () => [{ hostId: 'local', client: io.core }], spatialState: spatial,
    goalControl: goals.execute, goalParticipation: goals.participation, goalDelegations: goals.goalDelegations,
    spatialAgentControl: createHostSpatialAgentControl({ configurationPath, spatial, runtime, agentMuxContext: request => goals.contextForSpatialOpen(request) }) })
  await server.start(); cleanup.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); cleanup.push(() => rpc.dispose())
  return { io, goals, spatial, primary, rpc, socketPath: server.path }
}

async function closeDiscussionView(spatial: AgentMuxSpatialStateStore, tabId: string, regionId: string) {
  const { graph, revision } = (await spatial.read())!
  await spatial.commit({ expectedRevision: revision, allowEntityRemoval: true, graph: {
    ...graph, tabs: graph.tabs.filter(item => item.tabId !== tabId), regions: graph.regions.filter(item => item.regionId !== regionId),
    tabLayouts: { 'primary-tab': graph.tabLayouts['primary-tab']! },
    layouts: { [SCRATCH_WORKSPACE_ID]: createWorkspaceLayout('group', ['primary-tab']) }
  } })
}

it.each(['discussion', 'new-agent'] as const)('reads the original %s creation check after its view closes and refuses another Goal', async route => {
  const { rpc, io, goals, spatial } = await fixture()
  const goalId = 'original-check', otherId = 'different-check'
  for (const id of [goalId, otherId]) await seedStoredDemand(goals.demands, { id, title: 'Check the result' })
  const check = { goalId, mode: 'grounding' as const, operationId: 'original-inspection',
    ...(route === 'new-agent' ? { verificationTarget: { kind: 'new-agent' as const, spaceId: 'space', zoneId: 'zone', executorId: 'claude' } } : {}) }
  const result = await rpc.call('goal.discuss', check)
  if (result.receipt.route !== 'discussion' || !result.receipt.agentSessionId) throw Error('Expected a confirmed creation')
  const { tabId, regionId, agentSessionId } = result.receipt
  const created = await io.core.inspectAgentCreation(agentSessionId)
  if (created.kind !== 'agent' || !created.creation?.createdRun) throw Error('Expected an original creation Run')
  const before = await goals.demands.snapshot(), writes = [...io.writes], starts = io.start.mock.calls.length
  const proof = { hostId: 'local', agentSessionId, operationId: created.creation.createOperationId, expectedRun: created.creation.createdRun,
    evidence: 'creation-input' as const }
  await expect(rpc.call('goal.participation.confirm', { ...proof, goalId: otherId })).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(await goals.demands.snapshot()).toEqual(before)
  await closeDiscussionView(spatial, tabId, regionId)
  expect((await rpc.call('goal.discuss', check)).receipt).toEqual(result.receipt)
  expect(await goals.demands.snapshot()).toEqual(before)
  expect(io.start).toHaveBeenCalledTimes(starts)
  expect(io.writes).toEqual(writes)
  expect(io.stop).not.toHaveBeenCalled()
})

it('refuses a different Goal check even on the original PMO recipient and derived operation', async () => {
  const { goals, io, rpc } = await fixture()
  const creationOperationId = 'create-unresolved'
  const { goal } = await rpc.call('goal.create', { title: 'Original', operationId: creationOperationId, risk: 'low', confirmation: 'user' })
  const original = { goalId: goal.id, creationOperationId }
  const { receipt } = await rpc.call('goal.discuss', { goalId: goal.id, mode: 'open', operationId: 'open-original' })
  if (receipt.route !== 'discussion' || !receipt.agentSessionId || !receipt.hostId) throw Error('Expected the original PMO')
  const { hostId, agentSessionId, tabId, regionId } = receipt
  const expectedRun = io.core.agentSession(agentSessionId).run
  const operationId = await goalPmoOperation(original, 'discussion')
  const other = await seedStoredDemand(goals.demands, { id: 'other-check', title: 'Other' })
  const check = { goalId: other.demand.id, mode: 'grounding' as const, operationId,
    verificationTarget: { kind: 'agent' as const, hostId, agentSessionId, tabId, regionId } }
  const delivered = await rpc.call('goal.discuss', check)
  expect(delivered.goal.participations).toMatchObject([{ operationId, agentSessionId }])
  const before = await goals.demands.snapshot(), writes = [...io.writes]
  await expect(rpc.call('goal.participation.confirm', { ...original, hostId, agentSessionId, expectedRun, operationId, evidence: 'prompt-input' }))
    .rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect((await rpc.call('goal.inspect', { goalId: goal.id })).goal).toMatchObject({ supervisorSessionId: null,
    creationOrigin: { requesterParticipationId: null }, participations: [] })
  expect(await goals.demands.snapshot()).toEqual(before)
  expect(io.writes).toEqual(writes)
})

it.each(['discussion', 'verifier'] as const)('refuses a pre-existing independent %s creation before freezing identical public parameters', async route => {
  const { goals, io, rpc, spatial } = await fixture()
  const creationOperationId = 'unresolved-origin'
  const { goal } = await rpc.call('goal.create', { title: 'No discussion yet', operationId: creationOperationId, risk: 'low', confirmation: 'user' })
  const requestId = 'original-check'
  const operationId = route === 'discussion' ? goal.discussionOperationId! : 'goal_verify_' + deriveObjectId('goal-verification', JSON.stringify([goal.id, requestId]))
  const content = { kind: 'new-agent' as const, executorId: 'claude', prompt: getAmuxProtocolTemplate('goal-task', 'inspect'),
    ...(route === 'discussion' ? { inputRuntimeId: goal.creationOrigin!.inputRuntimeId! } : {}) }
  const context = vi.spyOn(goals, 'contextForSpatialOpen').mockResolvedValueOnce(undefined)
  const opened = await rpc.call('agent.open', { operationId, content,
    destination: { spaceId: 'space', zoneId: 'zone', newTab: true }, focus: false })
  expect(context).toHaveBeenCalledTimes(1)
  context.mockRestore()
  const agentSessionId = opened.agent!.agentSessionId
  const session = io.core.agentSession(agentSessionId)
  expect(session.creation).toMatchObject({ createOperationId: operationId, initialPrompt: 'confirmed' })
  const before = await goals.demands.snapshot(), writes = [...io.writes], starts = io.start.mock.calls.length
  const input = { goalId: goal.id, operationId, hostId: 'local', agentSessionId, expectedRun: session.run, evidence: 'creation-input' as const }
  await expect(rpc.call('goal.participation.confirm', { ...input, creationOperationId })).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  await expect(rpc.call('goal.participation.confirm', input)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  const check = { goalId: goal.id, operationId: requestId, mode: 'grounding' as const,
    ...(route === 'verifier' ? { verificationTarget: { kind: 'new-agent' as const, spaceId: 'space', zoneId: 'zone', executorId: 'claude' } } : {}) }
  await expect(rpc.call('goal.discuss', check)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  await expect(rpc.call('goal.discuss', check)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(readGoalDiscussionBinding((await spatial.read())!.graph, goal.id)).toBeNull()
  expect(await goals.demands.snapshot()).toEqual(before)
  expect(io.start).toHaveBeenCalledTimes(starts)
  expect(io.writes).toEqual(writes)
  expect(io.stop).not.toHaveBeenCalled()
})

it('keeps an unfrozen PMO creation operation free for the first authorized check', async () => {
  const { rpc, io, goals, spatial } = await fixture()
  const { goal } = await rpc.call('goal.create', { title: 'First check', operationId: 'original-reservation', risk: 'low', confirmation: 'user' })
  const before = await goals.demands.snapshot(), starts = io.start.mock.calls.length, writes = [...io.writes]
  const open = { operationId: goal.discussionOperationId!, content: { kind: 'new-agent' as const, executorId: 'claude',
    prompt: getAmuxProtocolTemplate('goal-task', 'inspect'), inputRuntimeId: goal.creationOrigin!.inputRuntimeId! },
    destination: { spaceId: 'space', zoneId: 'zone', newTab: true as const }, focus: false }
  await expect(rpc.call('agent.open', open)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(io.start).toHaveBeenCalledTimes(starts)
  expect(io.writes).toEqual(writes)
  expect(await goals.demands.snapshot()).toEqual(before)
  expect((await spatial.read())!.graph.regions).toHaveLength(1)
  const result = await rpc.call('goal.discuss', { goalId: goal.id, operationId: 'check-original', mode: 'grounding' })
  expect(result.goal.supervisorSessionId).toBe(result.receipt.agentSessionId)
  expect(result.goal.participations).toMatchObject([{ operationId: open.operationId, agentSessionId: result.receipt.agentSessionId }])
  expect(io.start).toHaveBeenCalledTimes(starts + 1)
  const ordinary = await rpc.call('agent.open', { ...open, operationId: 'goal_pmo_create_independent' })
  expect(ordinary.outcome).toBe('opened')
  expect(ordinary.agent?.agentSessionId).not.toBe(result.receipt.agentSessionId)
})

it('reads a concurrent winning check before rejecting a closed verification view', async () => {
  const { goals, io, rpc, spatial } = await fixture()
  const goalId = 'concurrent-check'
  await seedStoredDemand(goals.demands, { id: goalId, title: 'Check once' })
  const { receipt } = await rpc.call('goal.discuss', { goalId, mode: 'open', operationId: 'open-before-check' })
  if (receipt.route !== 'discussion' || !receipt.agentSessionId || !receipt.hostId) throw Error('Expected an original Agent')
  const { hostId, agentSessionId, tabId, regionId } = receipt
  const check = { goalId, mode: 'grounding' as const, operationId: 'concurrent-inspection',
    verificationTarget: { kind: 'agent' as const, hostId, agentSessionId, tabId, regionId } }
  const read = goals.demands.get.bind(goals.demands)
  const submit = vi.spyOn(io.core, 'submitAgentPrompt')
  let winner: typeof receipt | undefined
  vi.spyOn(goals.demands, 'get').mockImplementationOnce(async (...args) => {
    const stale = await read(...args)
    const result = await rpc.call('goal.discuss', check)
    if (result.receipt.route !== 'discussion') throw Error('The winning check did not reach its original discussion')
    winner = result.receipt
    await closeDiscussionView(spatial, tabId, regionId)
    return stale
  })
  const concurrent = await rpc.call('goal.discuss', check)
  expect(winner).toMatchObject({ route: 'discussion', agentSessionId })
  expect(concurrent.receipt).toEqual(winner)
  expect(concurrent.goal.participations).toHaveLength(1)
  const rejected = await rpc.call('goal.discuss', { ...check, operationId: 'fresh-after-close' })
  expect(rejected.receipt).toMatchObject({ route: 'rejected', reason: 'target-unavailable' })
  expect(submit).toHaveBeenCalledTimes(1)
  expect(io.stop).not.toHaveBeenCalled()
})

it.each(['live', 'closed'] as const)('repairs only the still present first verification binding after a lost commit (%s)', async view => {
  const { goals, io, spatial, rpc } = await fixture()
  const { goal } = await rpc.call('goal.create', { title: 'First check', operationId: 'create-check', risk: 'low', confirmation: 'user' })
  const request = { goalId: goal.id, operationId: 'first-check', mode: 'grounding' as const }
  const commit = vi.spyOn(spatial, 'commitOwnedResource').mockRejectedValueOnce(Error('Original binding unavailable'))
  await expect(rpc.call('goal.discuss', request)).rejects.toThrow('Original binding unavailable')
  const snapshot = (await spatial.read())!
  expect(readGoalDiscussionBinding(snapshot.graph, goal.id)).toBeNull()
  const region = snapshot.graph.regions.find(item => item.creationOperationId === goal.discussionOperationId)!
  const { tabId, regionId, agentSessionId } = region
  if (view === 'closed') await closeDiscussionView(spatial, tabId, regionId)
  const writes = [...io.writes], starts = io.start.mock.calls.length
  const repaired = await rpc.call('goal.discuss', request)
  expect(repaired.receipt).toMatchObject({ route: 'discussion', tabId, regionId, agentSessionId })
  expect(repaired.goal.supervisorSessionId).toBe(agentSessionId)
  const after = (await spatial.read())!
  const binding = readGoalDiscussionBinding(after.graph, goal.id)
  if (view === 'live') expect(binding).toMatchObject({ tabId, regionId, recipient: { agentSessionId } })
  else { expect(binding).toBeNull(); expect(after.graph.regions.some(item => item.regionId === regionId)).toBe(false) }
  expect((await rpc.call('goal.discuss', request)).receipt).toEqual(repaired.receipt)
  expect(commit).toHaveBeenCalledTimes(view === 'live' ? 2 : 1)
  expect((await goals.demands.get(goal.id))?.participations).toHaveLength(1)
  expect(io.start).toHaveBeenCalledTimes(starts)
  expect(io.writes).toEqual(writes)
  expect(io.stop).not.toHaveBeenCalled()
})

it('excludes a deleted verifier after the same Session is placed in a fresh Region', async () => {
  const { goals, io, rpc, spatial } = await fixture()
  const goalId = 'temporary-check'
  await seedStoredDemand(goals.demands, { id: goalId, title: 'Temporary' })
  const { receipt } = await rpc.call('goal.discuss', { goalId, mode: 'grounding', operationId: 'temporary',
    verificationTarget: { kind: 'new-agent', executorId: 'verifier', spaceId: 'space', zoneId: 'zone' } })
  if (receipt.route !== 'discussion' || !receipt.agentSessionId) throw Error('Expected a verifier')
  const temporary = io.core.agentSession(receipt.agentSessionId)
  expect(temporary.executorId).toBe('verifier')
  await goals.demands.remove(goalId)
  await closeDiscussionView(spatial, receipt.tabId, receipt.regionId)
  const { graph, revision } = (await spatial.read())!
  const tabId = 'reopened-tab', regionId = 'reopened-region'
  await spatial.commit({ expectedRevision: revision, graph: { ...graph,
    tabs: [...graph.tabs, { tabId, zoneId: 'zone', workspaceId: SCRATCH_WORKSPACE_ID, name: 'Reopened', regionIds: [regionId] }],
    regions: [...graph.regions, { tabId, regionId, kind: 'agent', agentSessionId: temporary.agentSessionId,
      runId: temporary.run.runId, execution: { hostId: 'local', cwd: temporary.workspacePath } }],
    layouts: { [SCRATCH_WORKSPACE_ID]: createWorkspaceLayout('group', ['primary-tab', tabId]) },
    tabLayouts: { ...graph.tabLayouts, [tabId]: createWorkbenchViewLayout(regionId) }
  } })
  const nextId = 'after-temporary'
  await seedStoredDemand(goals.demands, { id: nextId, title: 'New discussion' })
  const sources = vi.spyOn(goals.demands, 'discussionCreationSources')
  const list = vi.spyOn(goals.demands, 'list')
  const result = await rpc.call('goal.discuss', { goalId: nextId, mode: 'open', operationId: 'fresh', initialExecutorId: 'verifier' })
  expect(io.core.agentSession(result.receipt.agentSessionId!).executorId).toBe('claude')
  expect(sources.mock.calls[0]?.[0]).toEqual([io.core.agentSession('primary').creation!.createOperationId, temporary.creation!.createOperationId])
  expect(list).not.toHaveBeenCalled()
  expect(io.core.agentSession(temporary.agentSessionId).run).toEqual(temporary.run)
  expect(io.stop).not.toHaveBeenCalled()
})

it('keeps one manager role on the first Goal discussion and delivers only the requested context on reuse', async () => {
  const f = await fixture(), goalId = 'original-discussion'
  await seedStoredDemand(f.goals.demands, { id: goalId, title: 'Original Goal', description: 'Retain the initial evidence.' })
  const request = { goalId, mode: 'grill' as const, operationId: 'clarify-first' }
  const before = f.io.start.mock.calls.length
  const { receipt } = await f.rpc.call('goal.discuss', request)
  const sessionId = receipt.agentSessionId!
  const goal = (await f.goals.demands.get(goalId))!
  const initial = goal.discussionIntent!
  const role = goalRoleGuidance({ role: 'manager', goalId, source: { kind: 'goal-pmo-launch', operationId: goal.discussionOperationId! } })
  expect(initial.agentMuxNote.split(role)).toHaveLength(2)
  const first = (await f.io.core.sessionTimeline(sessionId)).items
  const context = first.find(item => item.kind === 'system_message')!.content
  expect(context).toContain(initial.agentMuxNote)
  expect(context?.split('Goal role: manager')).toHaveLength(2)
  expect(first.find(item => item.kind === 'user_message')?.content).toBe('Clarify this existing Goal.')

  const next = { ...request, operationId: 'clarify-again' }
  const reused = await f.rpc.call('goal.discuss', next)
  expect(reused.receipt.agentSessionId).toBe(sessionId)
  const saved = (await f.goals.demands.get(goalId))!
  expect(saved.discussionIntent).toEqual(initial)
  const input = saved.discussionInputs!.find(item => item.operationId === next.operationId)!
  expect(input.agentMuxNote).toContain(goalId)
  expect(input.agentMuxNote).not.toContain('Goal role: manager')
  const claim = await f.io.core.inspectAgentPromptSubmission({ kind: 'prompt', agentSessionId: sessionId,
    expectedRun: { runId: input.runId }, submissionId: next.operationId })
  expect(claim?.admission).toMatchObject({ acknowledged: true, intent: { message: {
    systemContext: input.agentMuxNote, userContent: 'Clarify this existing Goal.'
  } } })
  await f.rpc.call('goal.discuss', next)
  const timeline = (await f.io.core.sessionTimeline(sessionId)).items
  expect(timeline.filter(item => item.kind === 'user_message')).toHaveLength(2)
  expect(f.io.start.mock.calls.length).toBe(before + 1)
  expect(f.io.stop).not.toHaveBeenCalled()
})

it('concurrent public first discussions converge on one original Core creation and retain both explicit clarification inputs', async () => {
  const f = await fixture(), goalId = 'legacy-concurrent'
  await seedStoredDemand(f.goals.demands, { id: goalId, title: 'Original legacy Goal', description: 'Keep the same outcome and context.' })
  const prepare = f.goals.demands.prepareDiscussion.bind(f.goals.demands)
  let count = 0, release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  vi.spyOn(f.goals.demands, 'prepareDiscussion').mockImplementation(async (...args) => { if (++count === 2) release(); await gate; return prepare(...args) })
  const before = f.io.start.mock.calls.length
  const requests = ['first-request', 'second-request'].map(operationId => ({ goalId, mode: 'grill' as const, operationId }))
  const results = await Promise.allSettled(requests.map(request => f.rpc.call('goal.discuss', request)))
  const receipts = []
  for (let index = 0; index < results.length; index++) {
    const result = results[index]!
    // Only an explicit same-operation read/retry after the first calls settle;
    // an uncertain result never becomes a replacement operation or Session.
    receipts.push(result.status === 'fulfilled' ? result.value : await f.rpc.call('goal.discuss', requests[index]!))
  }
  expect(new Set(receipts.map(result => result.receipt.agentSessionId)).size).toBe(1)
  expect(f.io.start.mock.calls.length).toBe(before + 1)
  const goal = (await f.goals.demands.get(goalId))!, binding = readGoalDiscussionBinding((await f.spatial.read())!.graph, goalId)!
  expect(goal.discussionIntent?.requestOperationId).toBeOneOf(requests.map(request => request.operationId))
  expect(binding.recipient.kind).toBe('agent')
  const sessionId = receipts[0]!.receipt.agentSessionId!
  const session = await f.io.core.inspectAgentCreation(sessionId)
  expect(session).toMatchObject({ kind: 'agent', creation: { createOperationId: goal.discussionOperationId } })
  const timeline = await f.io.core.sessionTimeline(sessionId)
  const inputs = timeline.items.filter(item => item.kind === 'user_message' && item.content === 'Clarify this existing Goal.')
  expect(inputs).toHaveLength(2)
  expect(goal.creationOrigin).toBeUndefined(); expect(goal.supervisorSessionId).toBeNull(); expect(goal.plan).toBeUndefined()
  if (process.env.GOAL_PLANNING_FACTS) appendFileSync(process.env.GOAL_PLANNING_FACTS, JSON.stringify({ legacyConcurrent: { requests, initialOutcomes: results.map(result => result.status), receipts,
    startsBefore: before, startsAfter: f.io.start.mock.calls.length, inputCount: inputs.length, goal, binding } }) + '\n')
})

it('a real binding contributed during public reservation preserves the original Run and leaves manual input usable', async () => {
  const f = await fixture(), goalId = 'legacy-contributed'
  await seedStoredDemand(f.goals.demands, { id: goalId, title: 'Original legacy Goal' })
  const prepare = f.goals.demands.prepareDiscussion.bind(f.goals.demands), before = f.io.start.mock.calls.length
  const retained = { schema: 'agentmux.goal-discussion-binding.v1' as const, tabId: 'primary-tab', regionId: 'primary-region', recipient: { kind: 'agent' as const, hostId: 'local', agentSessionId: f.primary.agentSessionId } }
  vi.spyOn(f.goals.demands, 'prepareDiscussion').mockImplementation(async (...args) => {
    const receipt = await prepare(...args)
    await contributeGoalDiscussionBinding({ spatial: f.spatial, goalId, binding: retained })
    return receipt
  })
  let issue: unknown
  try { await f.rpc.call('goal.discuss', { goalId, mode: 'grill', operationId: 'original-contributed-request' }) } catch (error) { issue = error }
  expect(f.io.start.mock.calls.length).toBe(before)
  expect(issue).toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(readGoalDiscussionBinding((await f.spatial.read())!.graph, goalId)).toEqual(retained)
  const current = await f.io.core.readAgentSession(f.primary.agentSessionId)
  expect(current!.run).toEqual(f.primary.run)
  await f.io.core.submitAgentPrompt({ agentSessionId: f.primary.agentSessionId, ...agentPromptCondition(f.io.core.agentSession(f.primary.agentSessionId)),
    prompt: 'Manual input remains available.', operationId: 'original-manual-after-binding-conflict', authorHuman: true })
  const input = await f.io.core.inspectAgentPromptSubmission({ kind: 'prompt', agentSessionId: f.primary.agentSessionId, expectedRun: f.primary.run, submissionId: 'original-manual-after-binding-conflict' })
  expect(input?.admission?.acknowledged).toBe(true); expect(f.io.stop).not.toHaveBeenCalled()
  if (process.env.GOAL_PLANNING_FACTS) appendFileSync(process.env.GOAL_PLANNING_FACTS, JSON.stringify({ legacyBinding: { retained, startsBefore: before, startsAfter: f.io.start.mock.calls.length,
    originalRun: f.primary.run, retainedRun: current!.run, manualInput: input, goal: await f.goals.demands.get(goalId) } }) + '\n')
})

it('a public later discussion records ordinary participation without resolving a pending original Goal creator or Supervisor', async () => {
  const f = await fixture(), goalId = 'legacy-pending-origin'
  const before = (await seedStoredDemand(f.goals.demands, { id: goalId, title: 'Original legacy Goal' },
    { operationId: 'old-goal-create', creationOrigin: { requesterAsSupervisor: true } })).demand
  const starts = f.io.start.mock.calls.length
  const result = await f.rpc.call('goal.discuss', { goalId, mode: 'grill', operationId: 'old-goal-create' })
  const after = (await f.goals.demands.get(goalId))!
  expect(after.creationOrigin).toEqual(before.creationOrigin)
  expect(after.creationOrigin?.requesterParticipationId).toBeNull(); expect(after.creationOrigin?.supervisorDefaultPending).toBe(true)
  expect(after.supervisorSessionId).toBeNull()
  expect(after.participations).toHaveLength(1)
  expect(after.participations[0]).toMatchObject({ kind: 'discussion', agentSessionId: result.receipt.agentSessionId })
  expect(f.io.start.mock.calls.length).toBe(starts + 1)
  expect(after.plan).toBeUndefined()
  if (process.env.GOAL_PLANNING_FACTS) appendFileSync(process.env.GOAL_PLANNING_FACTS, JSON.stringify({ legacyOrigin: { request: 'old-goal-create', before, after, result,
    startsBefore: starts, startsAfter: f.io.start.mock.calls.length } }) + '\n')
})

it('a public CAS loser reads an already committed winner without needing another request or Native start', async () => {
  const f = await fixture(), goalId = 'legacy-cas-winner'
  await seedStoredDemand(f.goals.demands, { id: goalId, title: 'Original legacy Goal' })
  const prepare = f.goals.demands.prepareDiscussion.bind(f.goals.demands), before = f.io.start.mock.calls.length
  let winner!: Awaited<ReturnType<typeof f.rpc.call<'goal.discuss'>>>
  vi.spyOn(f.goals.demands, 'prepareDiscussion').mockImplementationOnce(async (...args) => {
    winner = await f.rpc.call('goal.discuss', { goalId, mode: 'grill', operationId: 'known-winner-request' })
    return prepare(...args)
  })
  const loser = await f.rpc.call('goal.discuss', { goalId, mode: 'grill', operationId: 'original-loser-request' })
  expect(loser.receipt.agentSessionId).toBe(winner.receipt.agentSessionId)
  expect(f.io.start.mock.calls.length).toBe(before + 1)
  const goal = (await f.goals.demands.get(goalId))!
  expect(goal.discussionIntent?.requestOperationId).toBe('known-winner-request')
  const timeline = await f.io.core.sessionTimeline(loser.receipt.agentSessionId!)
  const inputs = timeline.items.filter(item => item.kind === 'user_message' && item.content === 'Clarify this existing Goal.')
  expect(inputs).toHaveLength(2)
  if (process.env.GOAL_PLANNING_FACTS) appendFileSync(process.env.GOAL_PLANNING_FACTS, JSON.stringify({ legacyWinner: { goal, winner, loser, startsBefore: before,
    startsAfter: f.io.start.mock.calls.length, inputCount: inputs.length } }) + '\n')
})

async function nativeState(f: Awaited<ReturnType<typeof fixture>>, state: 'working' | 'done', id = f.primary.agentSessionId) {
  const previous = (await f.io.store.readMetadata(id))!, now = Date.now()
  await f.io.store.compareAndSwapMetadata(previous, { ...previous, semanticStatus: { state, source: 'native-hook', observedAt: now, stateEnteredAt: now,
    nativeTurnId: 'planning-' + now }, updatedAt: now })
  const core = f.io.core as unknown as { registry: { load(host: string): Promise<void> }; publisher: { publish(event: unknown): void } }
  await core.registry.load('local')
  core.publisher.publish({ type: 'agent-status', agentSessionId: id, state, evidence: { source: 'native-hook', observedAt: now } })
}
async function supervisor(f: Awaited<ReturnType<typeof fixture>>) {
  const capability = f.io.start.mock.calls.map(([spec]) => (spec as { env?: Record<string, string | undefined> }).env)
    .find(env => env?.AGENTMUX_AGENT_SESSION_ID === f.primary.agentSessionId)?.AGENTMUX_AGENT_CAPABILITY
  expect(capability).toEqual(expect.any(String))
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.socketPath },
    credentials: { agentSessionId: f.primary.agentSessionId, capability: capability! } })
  cleanup.push(() => rpc.dispose()); return rpc
}

it.each(['current', 'legacy'] as const)('keeps an authenticated Agent verification on its original message, author Run and recipient (%s)', async version => {
  const original = await fixture(), caller = await supervisor(original), { goals, io, rpc, primary } = original
  const goalId = 'agent-verification'
  await seedStoredDemand(goals.demands, { id: goalId, title: 'Check the result' })
  const opened = await rpc.call('goal.discuss', { goalId, mode: 'open', operationId: 'open-verification' })
  if (opened.receipt.route !== 'discussion' || !opened.receipt.agentSessionId) throw Error('Expected an original discussion')
  const { agentSessionId, tabId, regionId } = opened.receipt
  const recipient = io.core.agentSession(agentSessionId)
  const target = { kind: 'agent' as const, hostId: 'local', agentSessionId, tabId, regionId }
  const request = { goalId, mode: 'grounding' as const, operationId: 'agent-check' }
  await expect(caller.call('goal.discuss', { ...request, verificationTarget: target })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect((await goals.demands.get(goalId))!.discussionInputs).toBeUndefined()
  if (version === 'legacy') {
    const operationId = request.operationId, text = 'Original verification request'
    await goals.demands.prepareDiscussionInput(goalId, { operationId, hostId: target.hostId, agentSessionId, mode: request.mode,
      runId: recipient.run.runId, afterSubmissionId: null, callerAgentSessionId: primary.agentSessionId, prompt: 'Inspect', agentMuxNote: text })
    await expect(caller.call('goal.discuss', request)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
    expect(await io.core.readMessage({ operationId })).toBeNull()
    await caller.call('agent.send', { operationId, messageId: deriveObjectId('goal-discussion-message', operationId),
      correlationId: deriveObjectId('goal-discussion-grounding', goalId), target: { kind: 'agent-session', agentSessionId },
      expectedRun: recipient.run, text, execution: 'immediate', sourceChannel: 'api' })
  }
  const originalInput = await caller.call('goal.discuss', request).catch(error => {
    expect(error).toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  })
  const message = await io.core.readMessage({ operationId: request.operationId })
  expect(message?.envelope).toMatchObject({ senderSessionId: primary.agentSessionId, senderRunId: primary.run.runId,
    recipientSessionId: agentSessionId, recipientRunId: recipient.run.runId })
  const key = { kind: 'message' as const, agentSessionId, expectedRun: recipient.run, messageId: message!.envelope.messageId }
  await vi.waitFor(async () => expect((await io.core.inspectAgentPromptSubmission(key))?.admission?.acknowledged).toBe(true))
  const writes = [...io.writes]
  await closeDiscussionView(original.spatial, tabId, regionId)
  await expect(rpc.call('goal.discuss', request)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  const confirmed = await caller.call('goal.discuss', request)
  expect(confirmed.receipt).toMatchObject({ agentSessionId })
  if (originalInput) expect(confirmed.receipt).toEqual(originalInput.receipt)
  expect(confirmed.goal.participations).toMatchObject([{ agentSessionId, operationId: request.operationId }])
  expect((await io.core.readMessage({ operationId: request.operationId }))?.sequence).toBe(message?.sequence)
  expect(await io.core.inspectAgentPromptSubmission({ kind: 'prompt', agentSessionId, expectedRun: recipient.run, submissionId: request.operationId })).toBeNull()
  expect(io.writes).toEqual(writes)
})

it('registers an explicitly rejoined verification message on the original Goal without another delivery', async () => {
  const original = await fixture(), caller = await supervisor(original), { goals, io, rpc, spatial } = original
  const goalId = 'rejoined-verification', operationId = 'agent-check'
  await seedStoredDemand(goals.demands, { id: goalId, title: 'Check the result' })
  const opened = await rpc.call('goal.discuss', { goalId, mode: 'open', operationId: 'open-verification' })
  if (opened.receipt.route !== 'discussion' || !opened.receipt.agentSessionId) throw Error('Expected an original discussion')
  const { agentSessionId, tabId, regionId } = opened.receipt
  const expectedRun = io.core.agentSession(agentSessionId).run
  const request = { goalId, mode: 'grounding' as const, operationId }
  const proof = { goalId, operationId, agentSessionId, expectedRun, hostId: 'local', evidence: 'message-input' as const }
  const key = { kind: 'message' as const, agentSessionId, expectedRun, messageId: deriveObjectId('goal-discussion-message', operationId) }
  const kernel = (io.core as unknown as { kernel: { input(): Promise<unknown> } }).kernel
  const attempts = vi.spyOn(kernel, 'input').mockRejectedValueOnce(new AgentMuxError('Refused the whole input', 'CTXMUX_input_cursor_mismatch',
    'not_applied', { disposition: 'not_applied', confirmedInputBytes: 0 }))
  const rejoin = vi.spyOn(io.core, 'rejoinAgentInputWaiting')
  const settled = async () => {
    await Reflect.get(io.core, 'inputWaitingRecipients').waitForIdle()
    return (await caller.call('agent.input.inspect', { key })).input!
  }
  await expect(caller.call('goal.discuss', request)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  const rejected = await settled()
  expect(rejected.status).toBe('not-applied')
  expect(rejected.admission?.admission).toMatchObject({ inputKey: key, acknowledged: false, notApplied: true })
  await expect(caller.call('goal.discuss', request)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  await expect(caller.call('goal.participation.confirm', proof)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(rejoin).not.toHaveBeenCalled()
  expect(attempts).toHaveBeenCalledTimes(1)
  await caller.call('agent.input.rejoin', { ref: rejected.ref })
  const delivered = await settled()
  expect(delivered).toMatchObject({ key, originalControlOperationId: operationId, persistence: 'confirmed', status: 'terminal-confirmed',
    control: { deliveryKey: { ...key, attemptId: expect.any(String) }, retry: { previousKey: key } } })
  expect(delivered.admission?.admission).toMatchObject({ inputKey: delivered.control.deliveryKey,
    submissionId: delivered.control.deliveryKey!.attemptId, acknowledged: true })
  expect(await io.core.inspectAgentPromptSubmission(key)).toEqual(rejected.admission)
  const writes = [...io.writes], count = attempts.mock.calls.length, message = await io.core.readMessage({ operationId })
  await closeDiscussionView(spatial, tabId, regionId)
  const saved = await goals.demands.snapshot()
  await expect(rpc.call('goal.discuss', request)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  const read = vi.spyOn(io.core, 'inspectAgentInput')
  for (const change of [{ originalControlOperationId: 'another-operation' }, { persistence: 'observed' as const },
    { key: { ...key, expectedRun: { runId: 'other-run' } } }, { status: 'unknown' as const }]) {
    read.mockResolvedValueOnce({ ...delivered, ...change })
    await expect(caller.call('goal.discuss', request)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  }
  read.mockResolvedValueOnce({ ...delivered, control: { ...delivered.control, gateId: 'other-gate' } })
  await expect(caller.call('goal.discuss', request)).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  expect(await goals.demands.snapshot()).toEqual(saved)
  expect(attempts).toHaveBeenCalledTimes(count)
  read.mockClear()
  const confirmed = await caller.call('goal.discuss', request)
  expect(confirmed.goal.participations).toMatchObject([{ agentSessionId, operationId }])
  expect(read.mock.calls.map(([selector]) => selector)).toEqual(Array(2).fill({ kind: 'message-control', originalControlOperationId: operationId }))
  expect((await caller.call('goal.participation.confirm', proof)).goal.participations).toEqual(confirmed.goal.participations)
  expect((await caller.call('goal.discuss', request)).receipt).toEqual(confirmed.receipt)
  expect((await io.core.readMessage({ operationId }))?.sequence).toBe(message?.sequence)
  expect(rejoin).toHaveBeenCalledTimes(1)
  expect(attempts).toHaveBeenCalledTimes(count)
  expect(io.writes).toEqual(writes)
})

it('reconciles an Agent grill on its confirmed successor without sending another message', async () => {
  const original = await fixture(), caller = await supervisor(original), { goals, io, rpc } = original
  const goalId = 'rejoined-clarification', operationId = 'agent-clarify'
  await seedStoredDemand(goals.demands, { id: goalId, title: 'Clarify' })
  const opened = await rpc.call('goal.discuss', { goalId, mode: 'open', operationId: 'open-clarification' })
  const agentSessionId = opened.receipt.agentSessionId!, expectedRun = io.core.agentSession(agentSessionId).run
  const request = { goalId, mode: 'grill' as const, operationId }
  const key = { kind: 'message' as const, agentSessionId, expectedRun, messageId: deriveObjectId('goal-discussion-message', operationId) }
  const kernel = (io.core as unknown as { kernel: { input(): Promise<unknown> } }).kernel
  const attempts = vi.spyOn(kernel, 'input').mockRejectedValueOnce(new AgentMuxError('Refused the whole input', 'CTXMUX_input_cursor_mismatch',
    'not_applied', { disposition: 'not_applied', confirmedInputBytes: 0 }))
  const send = vi.spyOn(io.core, 'submitAgentMessage')
  const settled = async () => {
    await Reflect.get(io.core, 'inputWaitingRecipients').waitForIdle()
    return (await caller.call('agent.input.inspect', { key })).input!
  }
  await expect(caller.call('goal.discuss', request)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  const rejected = await settled()
  expect(rejected.status).toBe('not-applied')
  await expect(caller.call('goal.discuss', request)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect((await goals.demands.get(goalId))?.participations).toEqual([])
  await caller.call('agent.input.rejoin', { ref: rejected.ref })
  const delivered = await settled()
  expect(delivered).toMatchObject({ status: 'terminal-confirmed', control: { deliveryKey: { ...key, attemptId: expect.any(String) } } })
  const writes = [...io.writes], count = attempts.mock.calls.length
  const confirmed = await caller.call('goal.discuss', request)
  expect(confirmed.goal.participations).toMatchObject([{ agentSessionId, operationId }])
  expect((await caller.call('goal.discuss', request)).receipt).toEqual(confirmed.receipt)
  expect(send).toHaveBeenCalledTimes(1)
  expect(attempts).toHaveBeenCalledTimes(count)
  expect(io.writes).toEqual(writes)
})

it('retains the original queued discussion message before its first dispatch and lets a separate plan proceed', async () => {
  const f = await fixture(), { rpc, io, goals, primary, spatial } = f, caller = await supervisor(f)
  const goalId = 'queued-discussion', operationId = 'waiting-plan', messageId = deriveObjectId('goal-discussion-message', operationId)
  await seedStoredDemand(goals.demands, { id: goalId, title: 'Original work', supervisorSessionId: primary.agentSessionId,
    assigneeSessionIds: [primary.agentSessionId] })
  const { receipt } = await rpc.call('goal.discuss', { goalId, mode: 'open', operationId: 'original-discussion' })
  if (receipt.route !== 'discussion' || !receipt.agentSessionId) throw Error('Expected a discussion')
  const agentSessionId = receipt.agentSessionId, expectedRun = io.core.agentSession(agentSessionId).run
  const key = { kind: 'message' as const, agentSessionId, expectedRun, messageId }
  // Hold only the wake. Both original journal records are saved by the real Agent RPC.
  const wake = vi.spyOn(io.core as unknown as { scheduleInputWaiting(id: string): Promise<void> }, 'scheduleInputWaiting').mockResolvedValue(undefined)
  await caller.call('agent.send', { target: { kind: 'agent-session', agentSessionId }, expectedRun, operationId, messageId,
    correlationId: deriveObjectId('goal-discussion-plan', goalId), text: 'Original queued request', execution: 'immediate', sourceChannel: 'api' })
  const pending = (await caller.call('agent.input.inspect', { key })).input!
  expect(pending).toMatchObject({ key, status: 'waiting', persistence: 'confirmed', admission: null, originalControlOperationId: operationId })
  expect(await io.core.inspectAgentPromptSubmission(key)).toBeNull()
  await closeDiscussionView(spatial, receipt.tabId, receipt.regionId)
  const writes = [...io.requests], before = await goals.demands.snapshot()
  await expect(rpc.call('goal.discuss', { goalId, mode: 'plan', operationId })).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(await goals.demands.snapshot()).toEqual(before)
  expect(io.requests).toEqual(writes)
  expect(await io.core.hasAgentPromptClaim({ hostId: 'local', agentSessionId: primary.agentSessionId, messageId })).toBe(false)
  expect(await io.core.hasAgentPromptClaim({ hostId: 'local', agentSessionId, submissionId: messageId })).toBe(false)
  wake.mockRestore()
  await caller.call('agent.input.rejoin', { ref: pending.ref, scope: 'wake-only' })
  await Reflect.get(io.core, 'inputWaitingRecipients').waitForIdle()
  expect((await caller.call('agent.input.inspect', { key })).input).toMatchObject({ key, ref: pending.ref, status: 'terminal-confirmed' })
  await expect(rpc.call('goal.discuss', { goalId, mode: 'plan', operationId })).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  const fresh = await rpc.call('goal.discuss', { goalId, mode: 'plan', operationId: 'new-plan' })
  expect(fresh.receipt).toMatchObject({ route: 'supervisor', agentSessionId: primary.agentSessionId })
  expect(io.stop).not.toHaveBeenCalled()
})

it.each(['last', 'creation', 'middle', 'message', 'missing-creation'] as const)('checks the retired discussion Run after closing its view before routing a new plan to the Supervisor (%s)', async run => {
  const setup = await fixture(), { rpc, io, goals, spatial, primary } = setup
  const goalId = 'retired-plan', operationId = 'old-request'
  await seedStoredDemand(goals.demands, { id: goalId, title: 'Original outcome', supervisorSessionId: primary.agentSessionId,
    assigneeSessionIds: [primary.agentSessionId] })
  const { receipt } = await rpc.call('goal.discuss', { goalId, mode: 'open', operationId: 'open-retired' })
  if (receipt.route !== 'discussion' || !receipt.agentSessionId) throw Error('Expected an original discussion')
  const agentSessionId = receipt.agentSessionId, session = io.core.agentSession(agentSessionId)
  const advance = async (operationId: string) => {
    const stored = (await io.store.readMetadata(agentSessionId))!
    const resume = { kind: 'resume' as const, agentSessionId, expectedRun: stored.run, reservationId: 'resume-' + operationId,
      operationId, ownerId: 'private-owner', ownerPid: process.pid, expiresAt: Date.now() + 60_000 }
    await io.store.reserveLifecycle(resume)
    const { runId } = await io.start({ cwd: session.workspacePath })
    const next = { ...stored, run: { runId }, retiredRuns: [...(stored.retiredRuns ?? []), stored.run], updatedAt: stored.updatedAt + 1 }
    delete next.promptCompletionAdmission
    delete next.terminalPromptSubmission
    await io.store.commitLifecycle(resume, next)
    return next.run
  }
  const inputRun = run === 'middle' || run === 'message' || run === 'missing-creation' ? await advance('before-input') : session.run
  const recipient = await io.core.refreshAgentSession(agentSessionId)
  const key = run === 'message'
    ? { kind: 'message' as const, agentSessionId, expectedRun: inputRun, messageId: deriveObjectId('goal-discussion-message', operationId) }
    : { kind: 'prompt' as const, agentSessionId, expectedRun: inputRun, submissionId: operationId }
  if (key.kind === 'message') {
    const caller = await supervisor(setup)
    await caller.call('agent.send', { target: { kind: 'agent-session', agentSessionId }, expectedRun: inputRun, operationId,
      messageId: key.messageId, correlationId: deriveObjectId('goal-discussion-plan', goalId), text: 'Original input', execution: 'immediate', sourceChannel: 'api' })
    await Reflect.get(io.core, 'inputWaitingRecipients').waitForIdle()
  } else {
    await io.core.submitAgentPrompt({ agentSessionId, ...agentPromptCondition(recipient), prompt: 'Original input', operationId, authorHuman: true })
  }
  const expectedRun = run === 'last' ? session.run : await advance('after-input')
  const reservation = { kind: 'stop' as const, reservationId: 'retire-plan', ownerId: 'private-owner', ownerPid: process.pid,
    agentSessionId, expectedRun, operationId: 'retired-discussion-stop', expiresAt: Date.now() + 60_000,
    stopOperation: { daemonInstance: 'private-original-daemon', operationKey: 'private-stop', runId: expectedRun.runId } }
  await io.store.reserveLifecycle(reservation)
  await io.store.commitLifecycle(reservation, null)
  await closeDiscussionView(spatial, receipt.tabId, receipt.regionId)
  expect(await io.core.inspectAgentCreation(agentSessionId)).toMatchObject({ kind: 'retired-agent', run: expectedRun,
    history: { creation: { createdRun: session.run } } })
  if (run === 'missing-creation') {
    // Model an older retirement with a complete input ledger but no creation history.
    const db = new DatabaseSync(io.store.path)
    try {
      db.prepare("UPDATE retired_sessions SET json=json_remove(json,'$.history.creation') WHERE id=?").run(agentSessionId)
    } finally { db.close() }
    await expect(io.core.inspectAgentCreation(agentSessionId)).rejects.toMatchObject({ code: 'AGENT_CREATION_UNKNOWN' })
  }
  expect((await io.core.inspectAgentPromptSubmission(key))?.admission?.acknowledged).toBe(true)
  const before = await goals.demands.snapshot(), writes = [...io.writes], requests = [...io.requests], starts = io.start.mock.calls.length
  await expect(rpc.call('goal.discuss', { goalId, mode: 'plan', operationId })).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(await goals.demands.snapshot()).toEqual(before)
  expect(io.requests).toEqual(requests)
  expect(io.writes).toEqual(writes)
  const independentRequest = { goalId, mode: 'plan' as const, operationId: 'independent-plan' }
  if (run === 'middle') {
    vi.spyOn(io.core, 'hasAgentPromptClaim').mockResolvedValueOnce(undefined as unknown as boolean)
    await expect(rpc.call('goal.discuss', independentRequest)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
    expect(await goals.demands.snapshot()).toEqual(before)
    expect(io.requests).toEqual(requests)
    expect(io.writes).toEqual(writes)
  }
  const independent = await rpc.call('goal.discuss', independentRequest)
  expect(independent.receipt).toMatchObject({ route: 'supervisor', agentSessionId: primary.agentSessionId })
  if (run === 'missing-creation') {
    const retired = (await io.store.readRetiredAgentSession(agentSessionId))!
    const deleted = await io.store.deleteRecord(retired, 'delete-original')
    await io.store.cleanRecord(deleted.retirement)
    const saved = await goals.demands.snapshot(), sent = [...io.writes], attempted = [...io.requests]
    await expect(rpc.call('goal.discuss', { goalId, mode: 'plan', operationId }))
      .rejects.toMatchObject({ code: 'AGENT_SESSION_RECORD_DELETED' })
    expect(await goals.demands.snapshot()).toEqual(saved)
    expect(io.requests).toEqual(attempted)
    expect(io.writes).toEqual(sent)
  }
  expect(io.start).toHaveBeenCalledTimes(starts)
  expect(io.stop).not.toHaveBeenCalled()
})

it('retains a new planning request when the original spatial owner is unavailable', async () => {
  const { io, goals, rpc, primary } = await fixture({ omitSpatialOwner: true })
  const goalId = 'no-spatial-owner'
  await seedStoredDemand(goals.demands, { id: goalId, title: 'Original outcome', supervisorSessionId: primary.agentSessionId,
    assigneeSessionIds: [primary.agentSessionId] })
  const before = await goals.demands.snapshot(), writes = [...io.writes], requests = [...io.requests]
  await expect(rpc.call('goal.discuss', { goalId, mode: 'plan', operationId: 'unknown-owner' }))
    .rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(await goals.demands.snapshot()).toEqual(before)
  expect(io.requests).toEqual(requests)
  expect(io.writes).toEqual(writes)
})

it('a planning request refuses missing management and self-request before any Goal or Core input changes', async () => {
  const f = await fixture(), goalId = 'planning-without-manager'
  await seedStoredDemand(f.goals.demands, { id: goalId, title: 'Original Goal' })
  const before = await f.goals.demands.get(goalId), writes = [...f.io.writes], starts = f.io.start.mock.calls.length
  await expect(f.rpc.call('goal.discuss', { goalId, mode: 'plan', operationId: 'missing-supervisor-request' })).rejects.toMatchObject({ code: 'GOAL_PLAN_SUPERVISOR_REQUIRED' })
  expect(await f.goals.demands.get(goalId)).toEqual(before)
  await f.goals.demands.update(goalId, { supervisorSessionId: f.primary.agentSessionId, assigneeSessionIds: [f.primary.agentSessionId] })
  const assigned = await f.goals.demands.get(goalId), manager = await supervisor(f)
  await expect(manager.call('goal.discuss', { goalId, mode: 'plan', operationId: 'self-plan-request' })).rejects.toMatchObject({ code: 'GOAL_PLAN_REQUEST_SELF' })
  expect(await f.goals.demands.get(goalId)).toEqual(assigned)
  expect(f.io.writes).toEqual(writes); expect(f.io.start.mock.calls.length).toBe(starts); expect(f.io.stop).not.toHaveBeenCalled()
  await f.io.core.submitAgentPrompt({ agentSessionId: f.primary.agentSessionId, ...agentPromptCondition(f.io.core.agentSession(f.primary.agentSessionId)), prompt: 'Healthy manual input after refused plan request', operationId: 'manual-after-plan-refusal', authorHuman: true })
  expect((await f.io.core.inspectAgentPromptSubmission({ kind: 'prompt', agentSessionId: f.primary.agentSessionId, expectedRun: f.primary.run, submissionId: 'manual-after-plan-refusal' }))?.admission?.acknowledged).toBe(true)
})

it('a busy Supervisor retains coalesced planning operations and native eligibility sends the original input once', async () => {
  const f = await fixture(), goalId = 'busy-planning'
  await seedStoredDemand(f.goals.demands, { id: goalId, title: 'Original outcome', supervisorSessionId: f.primary.agentSessionId, assigneeSessionIds: [f.primary.agentSessionId] })
  await f.goals.demands.proposeAlignment(goalId, { summary: 'Original useful result', criteria: [{ id: 'result', text: 'Check the same outcome' }], openQuestions: [] })
  await nativeState(f, 'working'); await f.goals.start()
  const writes = [...f.io.writes]
  const results = await Promise.all(['planning-a', 'planning-b'].map(operationId => f.rpc.call('goal.discuss', { goalId, mode: 'plan', operationId })))
  expect(results.map(result => result.receipt.route)).toEqual(['supervisor', 'supervisor'])
  const requested = (await f.goals.demands.get(goalId))!, original = requested.patrols![0]!
  expect(requested.patrols).toHaveLength(1)
  expect(new Set(results.map(result => result.receipt.route === 'supervisor' ? result.receipt.requestOperationId : null))).toEqual(new Set([original.operationId]))
  expect(original.requestOperationIds).toHaveLength(1); expect(original.attempts[0]!.attemptedAt).toBeUndefined()
  expect(f.io.writes).toEqual(writes); expect(requested.discussionIntent).toBeUndefined(); expect(requested.participations).toEqual([])
  await f.goals.demands.prepareDispatch(goalId, { operationId: 'unrelated-start', hostId: 'local', agentSessionId: f.primary.agentSessionId,
    runId: f.primary.run.runId, execution: 'finite', prompt: 'Unrelated original execution' })
  const pending = await f.rpc.call('goal.plan', { goalId })
  expect(pending.patrolObservations?.[0]?.state).toBe('prepared')
  await nativeState(f, 'done')
  await vi.waitFor(async () => {
    const read = await f.rpc.call('goal.plan', { goalId })
    expect(read.patrolObservations?.[0]?.state).toBe('delivered')
  })
  const delivered = [...f.io.writes]
  expect(delivered.length).toBeGreaterThan(writes.length)
  for (const operationId of ['planning-a', 'planning-b']) await f.rpc.call('goal.discuss', { goalId, mode: 'plan', operationId })
  expect(f.io.writes).toEqual(delivered)
  const manager = await supervisor(f)
  await manager.call('goal.plan.revise', { goalId, revision: { operationId: 'actual-supervisor-plan', expectedRevision: 0, alignmentRevision: 1,
    nodes: [{ id: 'deliver', title: 'Deliver', outcome: 'Original outcome', dependsOn: [], criterionIds: ['result'], check: 'check original', executor: null }] } })
  const complete = await f.rpc.call('goal.plan', { goalId })
  expect(complete.patrolObservations?.[0]).toMatchObject({ state: 'planned', planRevision: 1 })
  await expect(manager.call('goal.patrol.report', { goalId, patrolOperationId: original.operationId, report: { operationId: 'not-plan-completion',
    summary: 'Input is not a saved plan', progress: [], nextOwner: { kind: 'human', agentSessionId: null, action: 'Review' } } })).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect((await f.goals.demands.get(goalId))!.patrols![0]!.report).toBeUndefined(); expect(f.io.stop).not.toHaveBeenCalled()
})

it.each(['changed-supervisor', 'removed-supervisor', 'changed-criteria', 'saved-plan'] as const)('a coalesced planning alias reconciles only its original request after %s', async change => {
  const f = await fixture(), goalId = 'retained-planning-alias'
  const next = await f.io.core.createAgent({ agentSessionId: 'next-manager', providerId: 'claude', executorId: 'claude', workspacePath: f.primary.workspacePath,
    createOperationId: 'next-manager-create', injectAgentMuxGuide: false })
  await seedStoredDemand(f.goals.demands, { id: goalId, title: 'Original outcome', supervisorSessionId: f.primary.agentSessionId, assigneeSessionIds: [f.primary.agentSessionId, next.agentSessionId] })
  await f.goals.demands.proposeAlignment(goalId, { summary: 'Original useful result', criteria: [{ id: 'result', text: 'Check the same outcome' }], openQuestions: [] })
  await nativeState(f, 'working'); await f.goals.start()
  const first = await f.rpc.call('goal.discuss', { goalId, mode: 'plan', operationId: 'planning-original' })
  const merged = await f.rpc.call('goal.discuss', { goalId, mode: 'plan', operationId: 'planning-alias' })
  expect(first.receipt).toMatchObject({ route: 'supervisor', requestOperationId: 'planning-original', agentSessionId: f.primary.agentSessionId })
  expect(merged.receipt).toMatchObject({ route: 'supervisor', requestOperationId: 'planning-original' })
  const original = (await f.goals.demands.get(goalId))!.patrols![0]!
  expect(original.requestOperationIds).toEqual(['planning-alias'])
  expect(original.attempts[0]!.attemptedAt).toBeUndefined()
  if (change === 'changed-supervisor' || change === 'removed-supervisor') {
    await f.goals.demands.update(goalId, { supervisorSessionId: change === 'changed-supervisor' ? next.agentSessionId : null })
  } else if (change === 'changed-criteria') {
    await f.goals.demands.proposeAlignment(goalId, { summary: 'Updated useful result', criteria: [{ id: 'updated', text: 'Check the updated outcome' }], openQuestions: [] })
  } else {
    const manager = await supervisor(f)
    await manager.call('goal.plan.revise', { goalId, revision: { operationId: 'actual-supervisor-plan', expectedRevision: 0, alignmentRevision: 1,
      nodes: [{ id: 'deliver', title: 'Deliver', outcome: 'Original outcome', dependsOn: [], criterionIds: ['result'], check: 'check original', executor: null }] } })
  }
  const before = (await f.goals.demands.get(goalId))!, writes = [...f.io.writes], starts = f.io.start.mock.calls.length
  // A protocol/runtime rejection must become a semantic assertion failure, not an infrastructure RED.
  const result = await f.rpc.call('goal.discuss', { goalId, mode: 'plan', operationId: 'planning-alias' })
    .then(value => ({ value, error: null }), error => ({ value: null, error: String(error) }))
  expect(result.error).toBeNull()
  expect(result.value!.receipt).toMatchObject({ route: 'supervisor', operationId: 'planning-alias', requestOperationId: original.operationId,
    hostId: 'local', agentSessionId: original.supervisorAgentSessionId })
  expect(await f.goals.demands.get(goalId)).toEqual(before)
  expect(before.patrols).toHaveLength(1); expect(before.patrols![0]!.attempts).toEqual(original.attempts)
  expect(f.io.writes).toEqual(writes); expect(f.io.start.mock.calls.length).toBe(starts); expect(f.io.stop).not.toHaveBeenCalled()
})

it('a Supervisor change keeps the original planning request stale and only a new operation targets the new manager', async () => {
  const f = await fixture(), goalId = 'changed-planning-supervisor'
  const next = await f.io.core.createAgent({ agentSessionId: 'next-manager', providerId: 'claude', executorId: 'claude', workspacePath: f.primary.workspacePath,
    createOperationId: 'next-manager-create', injectAgentMuxGuide: false })
  await seedStoredDemand(f.goals.demands, { id: goalId, title: 'Original outcome', supervisorSessionId: f.primary.agentSessionId, assigneeSessionIds: [f.primary.agentSessionId] })
  await nativeState(f, 'working'); await f.rpc.call('goal.discuss', { goalId, mode: 'plan', operationId: 'old-manager-request' })
  await f.goals.demands.update(goalId, { supervisorSessionId: next.agentSessionId, assigneeSessionIds: [f.primary.agentSessionId, next.agentSessionId] })
  expect((await f.rpc.call('goal.plan', { goalId })).patrolObservations?.[0]?.state).toBe('stale')
  const repeated = await f.rpc.call('goal.discuss', { goalId, mode: 'plan', operationId: 'old-manager-request' })
  expect(repeated.receipt.agentSessionId).toBe(f.primary.agentSessionId)
  const fresh = await f.rpc.call('goal.discuss', { goalId, mode: 'plan', operationId: 'explicit-new-manager-request' })
  expect(fresh.receipt.agentSessionId).toBe(next.agentSessionId)
  expect((await f.goals.demands.get(goalId))!.patrols).toHaveLength(2); expect(f.io.stop).not.toHaveBeenCalled()
})

it.each(['a plain prompt', 'a waiting prompt', 'another Goal check'] as const)('never borrows %s as a planning receipt on the same discussion', async source => {
  const f = await fixture(), goalId = 'claimed-planning-discussion'
  const next = await f.io.core.createAgent({ agentSessionId: 'real-manager', providerId: 'claude', executorId: 'claude', workspacePath: f.primary.workspacePath,
    createOperationId: 'real-manager-create', injectAgentMuxGuide: false })
  await seedStoredDemand(f.goals.demands, { id: goalId, title: 'Original outcome', supervisorSessionId: next.agentSessionId, assigneeSessionIds: [next.agentSessionId] })
  await contributeGoalDiscussionBinding({ spatial: f.spatial, goalId, binding: { schema: 'agentmux.goal-discussion-binding.v1', tabId: 'primary-tab', regionId: 'primary-region',
    recipient: { kind: 'agent', hostId: 'local', agentSessionId: f.primary.agentSessionId } } })
  const operationId = 'old-claimed-plan'
  const key = { kind: 'prompt' as const, agentSessionId: f.primary.agentSessionId, expectedRun: f.primary.run, submissionId: operationId }
  if (source === 'a waiting prompt') {
    vi.spyOn(f.io.core as unknown as { scheduleInputWaiting(id: string): Promise<void> }, 'scheduleInputWaiting').mockResolvedValue(undefined)
    await f.io.core.submitAgentPrompt({ agentSessionId: key.agentSessionId, expectedRun: key.expectedRun, execution: 'immediate',
      admissionIntent: { kind: 'manual-actor' }, prompt: 'Unsent user input', operationId, authorHuman: true })
    expect((await f.rpc.call('agent.input.inspect', { key })).input).toMatchObject({ key, status: 'waiting', persistence: 'confirmed', admission: null })
    expect(await f.io.core.inspectAgentPromptSubmission(key)).toBeNull()
  } else if (source === 'a plain prompt') {
    await f.io.core.submitAgentPrompt({ agentSessionId: f.primary.agentSessionId, ...agentPromptCondition(f.io.core.agentSession(f.primary.agentSessionId)),
      prompt: 'Make a plan for this existing Goal: ' + goalId + '.', operationId, authorHuman: true })
  } else {
    await seedStoredDemand(f.goals.demands, { id: 'other-goal', title: 'Different outcome' })
    await f.rpc.call('goal.discuss', { goalId: 'other-goal', operationId, mode: 'grounding',
      verificationTarget: { kind: 'agent', hostId: 'local', agentSessionId: f.primary.agentSessionId, tabId: 'primary-tab', regionId: 'primary-region' } })
  }
  const writes = [...f.io.writes], requests = [...f.io.requests]
  const before = await f.goals.demands.snapshot()
  await expect(f.rpc.call('goal.discuss', { goalId, mode: 'plan', operationId })).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(await f.goals.demands.snapshot()).toEqual(before)
  expect(f.io.requests).toEqual(requests)
  expect(f.io.writes).toEqual(writes); expect((await f.goals.demands.get(goalId))!.patrols).toBeUndefined()
  const fresh = await f.rpc.call('goal.discuss', { goalId, mode: 'plan', operationId: 'explicit-new-plan' })
  if (source === 'a waiting prompt') expect((await f.rpc.call('agent.input.inspect', { key })).input).toMatchObject({ key, status: 'waiting', admission: null })
  expect(fresh.receipt).toMatchObject({ route: 'supervisor', agentSessionId: next.agentSessionId })
  expect(readGoalDiscussionBinding((await f.spatial.read())!.graph, goalId)?.recipient).toMatchObject({ agentSessionId: f.primary.agentSessionId })
})

it('reconciles an original frozen planning creation without sending another request', async () => {
  const { io, goals, rpc, spatial } = await fixture()
  const goalId = 'original-frozen-plan', operationId = 'saved-plan-request'
  const created = await seedStoredDemand(goals.demands, { id: goalId, title: 'Original plan' })
  const openId = await goalPmoOperation({ goalId, creationOperationId: operationId }, 'discussion-create')
  const destination = { spaceId: 'space', zoneId: 'zone' }
  const content = { kind: 'new-agent' as const, executorId: 'claude', prompt: 'Original planning request' }
  await goals.demands.prepareDiscussion(goalId, openId, { requestOperationId: operationId, mode: 'plan', ...destination,
    executorId: content.executorId, prompt: content.prompt, agentMuxNote: 'Saved planning instructions' }, created.demand.updatedAt)
  const opened = await rpc.call('agent.open', { operationId: openId, content, destination: { ...destination, newTab: true }, focus: false })
  const { tabId, regionId } = opened.to!, agentSessionId = opened.agent!.agentSessionId
  await contributeGoalDiscussionBinding({ spatial, goalId, binding: { schema: 'agentmux.goal-discussion-binding.v1', tabId, regionId,
    recipient: { kind: 'agent', hostId: 'local', agentSessionId } } })
  const writes = [...io.writes], requests = [...io.requests], starts = io.start.mock.calls.length
  const result = await rpc.call('goal.discuss', { goalId, operationId, mode: 'plan' })
  expect(result.receipt).toMatchObject({ route: 'discussion', agentSessionId, tabId, regionId })
  await expect(rpc.call('goal.discuss', { goalId, operationId, mode: 'plan', executorId: 'verifier' }))
    .rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  const { revision } = (await spatial.read())!
  await spatial.commitOwnedResource({ key: goalDiscussionBindingKey(goalId), expectedRevision: revision, value: {
    schema: 'agentmux.goal-discussion-binding.v1', tabId: 'primary-tab', regionId: 'primary-region',
    recipient: { kind: 'agent', hostId: 'local', agentSessionId } } })
  await expect(rpc.call('goal.discuss', { goalId, operationId, mode: 'plan' })).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(io.requests).toEqual(requests)
  expect(io.writes).toEqual(writes)
  expect(io.start).toHaveBeenCalledTimes(starts)
  expect((await goals.demands.get(goalId))?.patrols).toBeUndefined()
})

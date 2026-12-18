import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDemandStore } from '@agentmux/demand'
import { createHostGoalDiscussions } from '../src/goal-discussions.js'
import { ScratchTopics } from '../src/mote-resources.js'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID } from '../src/mote-topic-model.js'
import { AGENTMUX_CONTROL_SCHEMA_VERSION, type AgentMuxControlRequest } from '@agentmux/core/control'
import { AGENTMUX_SPATIAL_AGENT_OPEN_RESOURCE } from '@agentmux/core/spatial-state'
import { goalPmoOperation } from '../src/goal-pmo-origin.js'
import { rpcControlRequest, assertControlResultTarget } from '../../../packages/core/src/rpc-business-codec.js'
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const close of cleanup.splice(0)) await close() })
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'goal-discussion-')); cleanup.push(() => rm(root, { recursive: true, force: true }))
  const demands = openDemandStore({ root: join(root, 'demands') }), operationId = 'goal_pmo_create_original'
  await seedStoredDemand(demands, { id: 'original-goal', title: 'Original Goal' }, { operationId: 'original-create', discussionOperationId: operationId, creationOrigin: { requesterAsSupervisor: true } })
  const configurationPath = join(root, 'configuration.json'), path = join(root, 'mote')
  const launch = { label: 'Original Agent', command: 'original-agent', args: [], env: {}, injectAgentMuxGuide: false }
  const config = { executors: { codex: { ...launch, providerId: 'codex' }, claude: { ...launch, providerId: 'claude' } }, workspaces: [{ id: SCRATCH_WORKSPACE_ID, hostId: 'local', path: root }] }
  await writeFile(configurationPath, JSON.stringify(config))
  let quickMode: unknown = { status: 'missing' }
  vi.spyOn(ScratchTopics.prototype, 'read').mockImplementation(async () => ({ kind: 'mote', identityDirectoryPath: path, physicalDirectoryPath: path, quickMode }) as never)
  const graph: any = { spaces: [{ spaceId: 'original-space', kind: 'mote', topicId: PMO_TEAMS_TOPIC_ID, hostId: 'local', directoryPath: path, name: 'Original' }],
    zones: [{ zoneId: 'original-zone', kind: 'home', hostId: 'local', directoryPath: path, workspaceId: SCRATCH_WORKSPACE_ID }], bindings: [{ spaceId: 'original-space', zoneId: 'original-zone' }], tabs: [], regions: [], layouts: {}, resources: {} }
  const agentCreation = vi.fn(async (_hostId: string, agentSessionId: string) => ({ kind: 'agent', agentSessionId, run: { runId: 'original-run' }, executorId: 'claude', providerId: 'claude', workspacePath: path }))
  const call = vi.fn(async (_method: string, _input: unknown) => { throw new Error('native-boundary') })
  const ownerFor = (store: typeof demands) => createHostGoalDiscussions({ configurationPath, demands: store, spatial: { read: async () => ({ graph }) } as never,
    runtime: { agentCreation, readInputEpoch: async () => 'original-input-epoch' } as never, call: call as never, confirmParticipation: async () => {} })
  const restart = () => {
    const store = openDemandStore({ root: join(root, 'demands') })
    return { demands: store, owner: ownerFor(store) }
  }
  const request = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, operation: 'demand.discuss', requestId: 'original-discussion',
    demandId: 'original-goal', mode: 'grill' } as const satisfies Extract<AgentMuxControlRequest, { operation: 'demand.discuss' }>
  const bot = (hostId = 'local') => { graph.tabs.push({ tabId: 'original-tab', zoneId: 'original-zone' }); graph.regions.push({ kind: 'agent', tabId: 'original-tab', regionId: 'original-region', agentSessionId: 'original-bot', runId: 'original-run', execution: { hostId } }) }
  return { demands, owner: ownerFor(demands), restart, request, operationId, graph, bot, agentCreation, call, quick: (value: unknown) => { quickMode = value } }
}
it('keeps old Goal data absent and refuses an unconfirmed source without a native action', async () => {
  const f = await fixture()
  await seedStoredDemand(f.demands, { id: 'old-goal', title: 'Original old Goal' })
  await expect(f.owner.execute({ ...f.request, demandId: 'old-goal' }, {})).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect((await f.demands.get('old-goal'))).not.toHaveProperty('discussionOperationId'); expect(f.call).not.toHaveBeenCalled()
})
it('an exactly empty primary Mote needs its explicit first selection and freezes that same request', async () => {
  const f = await fixture()
  await expect(f.owner.execute(f.request, {})).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(f.call).not.toHaveBeenCalled()
  await expect(f.owner.execute({ ...f.request, executorId: 'claude' }, {})).rejects.toThrow('native-boundary')
  expect((await f.demands.get(f.request.demandId))!.discussionIntent).toMatchObject({ executorId: 'claude', mode: 'grill', requestOperationId: f.request.requestId })
  await expect(f.owner.execute({ ...f.request, mode: 'grounding' }, {})).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(f.call).toHaveBeenCalledTimes(1)
})
it('a retained known bot supplies its actual Executor and cannot be replaced by a client default', async () => {
  const f = await fixture(); f.bot()
  await expect(f.owner.execute({ ...f.request, executorId: 'codex' }, {})).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(f.call).not.toHaveBeenCalled()
  await expect(f.owner.execute(f.request, {})).rejects.toThrow('native-boundary')
  expect(f.call.mock.calls[0]![1]).toMatchObject({ content: { executorId: 'claude' } })
})
it('uses the launcher preference only on an empty Mote and lets a real bot supply its own executor', async () => {
  const f = await fixture()
  await expect(f.owner.execute({ ...f.request, mode: 'grounding', initialExecutorId: 'codex' }, {})).rejects.toThrow('native-boundary')
  expect(f.call.mock.calls[0]![1]).toMatchObject({ content: { executorId: 'codex' } })
  const second = await seedStoredDemand(f.demands, { id: 'second', title: 'Another request' })
  f.bot()
  const next = { ...f.request, demandId: second.demand.id, mode: 'grounding' as const, requestId: 'next' }
  await expect(f.owner.execute({ ...next, executorId: 'codex' }, {})).resolves.toMatchObject({ receipt: { route: 'rejected', reason: 'executor-conflict' } })
  expect((await f.demands.get('second'))?.discussionIntent).toBeUndefined()
  await expect(f.owner.execute({ ...next, initialExecutorId: 'codex' }, {})).rejects.toThrow('native-boundary')
  expect(f.call.mock.calls[1]![1]).toMatchObject({ content: { executorId: 'claude' } })
})
it('retains the chosen Mote and exact first input after an uncertain creation even when its defaults change', async () => {
  const f = await fixture()
  const actor = { principal: { kind: 'user' as const, id: 'person' } }
  f.graph.spaces[0].topicId = 'another-mote'
  f.quick({ status: 'saved', defaults: { executorId: 'claude' } })
  const target = { kind: 'mote' as const, spaceId: 'original-space', zoneId: 'original-zone' }
  const request = { ...f.request, mode: 'grounding' as const, verificationTarget: target }
  await expect(f.owner.execute(request, actor)).rejects.toThrow('native-boundary')
  const first = f.call.mock.calls[0]![1] as any
  expect(first).toMatchObject({ content: { executorId: 'claude', prompt: expect.any(String) }, destination: { spaceId: target.spaceId, zoneId: target.zoneId } })
  const source = { ...first, operation: 'agent.open', requestId: first.operationId }
  expect(await f.owner.contextForSpatialOpen(source)).toContain(f.request.demandId)
  await expect(f.owner.contextForSpatialOpen({ ...source, content: { ...source.content, prompt: 'Replace this request' } })).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  f.quick({ status: 'saved', defaults: { executorId: 'codex' } })
  await expect(f.owner.execute(request, actor)).rejects.toThrow('native-boundary')
  expect(f.call.mock.calls[1]![1]).toEqual(first)
  const frozen = await f.demands.get(request.demandId)
  expect(frozen?.verificationCreations).toHaveLength(1)
  expect(frozen?.discussionIntent).toBeUndefined()
  await expect(f.owner.execute(request, { principal: { kind: 'user', id: 'other' } })).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  await expect(f.owner.execute({ ...f.request, mode: 'grounding' }, actor)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(f.call).toHaveBeenCalledTimes(2)
})
const memberships = ['only verifier', 'ordinary bot', 'explicit executor', 'explicit conversation', 'other Session', 'unrelated creation'] as const
it.each(memberships.flatMap(scenario => ['active', 'deleted', 'restarted'].map(stage => [scenario, stage] as const)))(
  'infers a first discussion configuration from original Mote membership (%s, %s)', async (scenario, stage) => {
    const { demands, owner, graph, bot, request, quick, restart, call, agentCreation } = await fixture()
    const target = { kind: 'new-agent' as const, spaceId: 'original-space', zoneId: 'original-zone', executorId: 'claude' }
    const actor = { principal: { kind: 'user' as const, id: 'person' } }
    await expect(owner.execute({ ...request, mode: 'grounding', verificationTarget: target }, actor)).rejects.toThrow('native-boundary')
    const saved = (await demands.get(request.demandId))!.verificationCreations![0]!
    const operationId = scenario === 'unrelated creation' ? saved.operationId + '-other' : saved.operationId
    bot()
    const region = graph.regions[0]
    graph.tabs[0].regionIds = [region.regionId]
    region.creationOperationId = operationId
    graph.resources[AGENTMUX_SPATIAL_AGENT_OPEN_RESOURCE] = { schema: 'agentmux.spatial-agent-open.v1', requests: {
      [operationId]: { requestId: operationId, executorId: 'claude', digest: 'original', execution: { hostId: 'local', workspacePath: graph.zones[0].directoryPath },
        agentSessionId: scenario === 'other Session' ? 'previous-occupant' : region.agentSessionId,
        address: { tabId: region.tabId, regionId: region.regionId, spaceId: target.spaceId, zoneId: target.zoneId } }
    } }
    if (scenario === 'ordinary bot') {
      graph.tabs.push({ tabId: 'ordinary-tab', zoneId: target.zoneId, regionIds: ['ordinary-region'] })
      graph.regions.push({ kind: 'agent', tabId: 'ordinary-tab', regionId: 'ordinary-region', agentSessionId: 'ordinary-bot',
        runId: 'original-run', execution: { hostId: 'local' } })
    }
    if (scenario === 'explicit executor') quick({ status: 'saved', defaults: { executorId: 'claude' } })
    if (scenario === 'explicit conversation') {
      graph.layouts.scratch = { groups: [{ id: 'group', tabOrder: [region.tabId] }] }
      quick({ status: 'saved', defaults: { conversation: { hostId: 'local', tabId: region.tabId, regionId: region.regionId,
        sessionId: region.agentSessionId, displayWorkspaceId: 'scratch', groupId: 'group' } } })
    }
    await seedStoredDemand(demands, { id: 'following', title: 'Another Goal' })
    if (stage !== 'active') await demands.remove(request.demandId)
    const current = stage === 'restarted' ? restart() : { demands, owner }
    const list = vi.spyOn(current.demands, 'list')
    await expect(current.owner.execute({ ...request, demandId: 'following', requestId: 'following-request', initialExecutorId: 'codex' }, actor)).rejects.toThrow('native-boundary')
    const next = call.mock.calls[1]![1] as any
    expect(next.content.executorId).toBe(scenario === 'only verifier' ? 'codex' : 'claude')
    expect(await current.owner.contextForSpatialOpen({ ...next, operation: 'agent.open', requestId: next.operationId })).toContain('Another Goal')
    if (scenario === 'only verifier' || scenario === 'explicit executor') expect(agentCreation).not.toHaveBeenCalled()
    if (scenario === 'ordinary bot') expect(agentCreation.mock.calls).toEqual([['local', 'ordinary-bot']])
    expect(list).not.toHaveBeenCalled()
  })
it('requires one complete verification destination, an explicit operation and a matching receipt', () => {
  const target = { kind: 'agent', hostId: 'local', agentSessionId: 'agent', tabId: 'tab', regionId: 'region' }
  const params = { goalId: 'goal', mode: 'grounding', verificationTarget: target, operationId: 'request' }
  const request = rpcControlRequest('goal.discuss', params)
  expect(request).toMatchObject({ operation: 'demand.discuss', verificationTarget: target })
  for (const patch of [{ operationId: undefined }, { mode: 'open' }, { mode: 'closeout', expectedCloseoutBasis: 'basis' },
    { initialExecutorId: 'fallback' }, { executorId: 'other' }, { verificationTarget: { ...target, extra: 'ignored' } }, { verificationTarget: { ...target, tabId: '' } }])
    expect(() => rpcControlRequest('goal.discuss', { ...params, ...patch })).toThrow()
  const receipt = { mode: 'grounding', route: 'discussion', demandId: 'goal', requestId: 'request', ...target, hostId: 'another' }
  expect(() => assertControlResultTarget(request, { operation: 'demand.discuss', demand: { id: 'goal' }, receipt } as never)).toThrow()
})
it('several original discussions with the same verified configuration do not block another new Goal', async () => {
  const f = await fixture(); f.bot(); f.graph.tabs.push({ tabId: 'second-tab', zoneId: 'original-zone' })
  f.graph.regions.push({ kind: 'agent', tabId: 'second-tab', regionId: 'second-region', agentSessionId: 'second-bot', runId: 'original-run', execution: { hostId: 'local' } })
  await expect(f.owner.execute(f.request, {})).rejects.toThrow('native-boundary')
  expect(f.agentCreation).toHaveBeenCalledWith('local', 'original-bot'); expect(f.agentCreation).toHaveBeenCalledWith('local', 'second-bot')
  expect(f.call.mock.calls[0]![1]).toMatchObject({ content: { executorId: 'claude' } })
})
it('a foreign execution reference never borrows a same-ID local bot', async () => {
  const f = await fixture(); f.bot('original-remote')
  await expect(f.owner.execute({ ...f.request, executorId: 'codex' }, {})).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(f.agentCreation).not.toHaveBeenCalled(); expect(f.call).not.toHaveBeenCalled()
})
it('the exact frozen platform source refuses another valid placement before native creation', async () => {
  const f = await fixture()
  await expect(f.owner.execute({ ...f.request, executorId: 'claude' }, {})).rejects.toThrow('native-boundary')
  const original = f.call.mock.calls[0]![1] as any
  const canonical = { ...original, schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, operation: 'agent.open', requestId: original.operationId } as Extract<AgentMuxControlRequest, { operation: 'agent.open' }>
  expect(await f.owner.contextForSpatialOpen(canonical)).toContain('Original Goal facts:')
  const { newTab: _newTab, ...placement } = canonical.destination
  await expect(f.owner.contextForSpatialOpen({ ...canonical, destination: { ...placement, tabId: 'another-tab', regionId: 'another-launcher' } })).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  await expect(f.owner.contextForSpatialOpen({ ...canonical, focus: true })).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
})
it('a new planning request never reserves a dedicated discussion or starts a replacement Agent', async () => {
  const f = await fixture(), before = await f.demands.get(f.request.demandId)
  await expect(f.owner.execute({ ...f.request, mode: 'plan', executorId: 'claude' }, {})).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(await f.demands.get(f.request.demandId)).toEqual(before)
  expect(f.call).not.toHaveBeenCalled()
})
it('an explicit legacy discussion uses a distinct original source and preserves pending Goal creation provenance', async () => {
  const f = await fixture()
  await seedStoredDemand(f.demands, { id: 'legacy', title: 'Original legacy Goal' }, { operationId: 'same-request', creationOrigin: { requesterAsSupervisor: true } })
  const before = (await f.demands.get('legacy'))!
  const request = { ...f.request, demandId: 'legacy', requestId: 'same-request', mode: 'grill' as const, executorId: 'claude' }
  await expect(f.owner.execute(request, {})).rejects.toThrow('native-boundary')
  const goal = (await f.demands.get('legacy'))!, expected = await goalPmoOperation({ goalId: goal.id, creationOperationId: request.requestId }, 'discussion-create')
  expect(goal.discussionOperationId).toBe(expected); expect(expected).toMatch(/^goal_pmo_create_/u)
  expect(expected).not.toBe(await goalPmoOperation({ goalId: goal.id, creationOperationId: request.requestId }, 'create'))
  expect(goal.discussionIntent).toMatchObject({ requestOperationId: request.requestId, mode: 'grill', prompt: 'Clarify this existing Goal.' })
  expect(goal.creationOrigin).toEqual(before.creationOrigin); expect(goal.supervisorSessionId).toBeNull(); expect(goal.participations).toEqual(before.participations)
  const call = f.call.mock.calls[0]![1] as any
  expect(call.operationId).toBe(expected)
  expect(await f.owner.contextForSpatialOpen({ ...call, schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, operation: 'agent.open', requestId: expected })).toBe(goal.discussionIntent!.agentMuxNote)
})

it('a canonical binding contributed during reservation prevents any replacement creation', async () => {
  const f = await fixture()
  await seedStoredDemand(f.demands, { id: 'legacy', title: 'Retained work' })
  const prepare = f.demands.prepareDiscussion.bind(f.demands)
  vi.spyOn(f.demands, 'prepareDiscussion').mockImplementation(async (...args) => {
    const receipt = await prepare(...args)
    f.bot()
    f.graph.tabs[0]!.regionIds = ['original-region']
    f.graph.resources['owned:goal-discussion:legacy'] = { schema: 'agentmux.goal-discussion-binding.v1', tabId: 'original-tab', regionId: 'original-region',
      recipient: { kind: 'agent', hostId: 'local', agentSessionId: 'original-bot' } }
    return receipt
  })
  await expect(f.owner.execute({ ...f.request, demandId: 'legacy', mode: 'grill', executorId: 'claude' }, {})).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(f.call).not.toHaveBeenCalled()
  expect(f.graph.resources['owned:goal-discussion:legacy'].recipient.agentSessionId).toBe('original-bot')
  expect((await f.demands.get('legacy'))!.discussionIntent?.mode).toBe('grill')
})

it('failed spatial observation never reserves a legacy discussion or reaches Native creation', async () => {
  const f = await fixture()
  await seedStoredDemand(f.demands, { id: 'legacy', title: 'Retained work' })
  const before = await f.demands.get('legacy')
  const owner = createHostGoalDiscussions({ configurationPath: '', demands: f.demands, spatial: { read: async () => null } as never,
    runtime: {} as never, call: f.call as never, confirmParticipation: async () => {} })
  await expect(owner.execute({ ...f.request, demandId: 'legacy', mode: 'grill' }, {})).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(await f.demands.get('legacy')).toEqual(before); expect(f.call).not.toHaveBeenCalled()
})

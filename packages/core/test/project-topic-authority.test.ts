import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { mintObjectId } from '../src/object-id.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { homeZoneId } from '../src/space-identity.js'
import { readSpaceSnapshot } from '../src/space-authority-stream.js'
import { addProjectTopic, projectCatalog, projectTopicZoneId, registerProjectDescription, type AgentMuxSpatialGraph } from '../src/spatial-graph.js'
import { createWorkspaceLayout } from '../src/spatial-layout.js'
import { AgentMuxSpatialStateStore } from '../src/spatial-state.js'
import { fixturePath } from './helpers/fixture-values.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'

const refusal = { code: 'PROJECT_TOPIC_AUTHORITY_CONFLICT' }

function projects() {
  const hostId = 'local', workspaceId = 'repo', directoryPath = fixturePath('project/repo')
  const graph: AgentMuxSpatialGraph = {
    spaces: [], zones: [{ zoneId: 'directory', workspaceId, directoryPath, hostId, kind: 'directory', branch: null }],
    bindings: [{ spaceId: 'original', zoneId: 'directory' }],
    tabs: [{ tabId: 'work', zoneId: 'directory', name: null, workspaceId, regionIds: ['pane'] }],
    regions: [{ tabId: 'work', regionId: 'pane', kind: 'agent', agentSessionId: 'session', runId: 'run',
      execution: { hostId, cwd: directoryPath } }],
    layouts: { repo: createWorkspaceLayout('group', ['work']) },
    tabLayouts: { work: { root: { type: 'leaf', regionId: 'pane' }, activeRegionId: 'pane' } },
    resources: { 'tab:work': { draft: 'Retain this' } }
  }
  for (const spaceId of ['original', 'display', 'third'])
    registerProjectDescription(graph, { spaceId, hostId, categoryId: mintObjectId(), title: spaceId,
      directoryPath: fixturePath('project/' + spaceId), revision: null })
  const topicId = mintObjectId(), zoneId = projectTopicZoneId(topicId)
  const saved = addProjectTopic(graph, { topicId, title: 'Research', sourceZoneId: 'directory', spaceId: 'original', expectedRevision: 1 })
  saved.bindings.push({ spaceId: 'display', zoneId }, { spaceId: 'third', zoneId })
  saved.tabs[0]!.zoneId = zoneId
  const homeId = homeZoneId('content')
  saved.zones.push({ zoneId: homeId, workspaceId: 'library', kind: 'home', hostId, directoryPath: fixturePath('library/home'), branch: null })
  saved.resources['zone:' + homeId] = { spaceId: 'content', topicId: mintObjectId(), workspaceId: 'library', contentKind: 'topic', ownerSpaceId: 'original' }
  saved.bindings.push({ spaceId: 'original', zoneId: homeId }, { spaceId: 'display', zoneId: homeId })
  return { graph: saved, topicId, zoneId, homeId }
}

async function open(graph: AgentMuxSpatialGraph) {
  const root = await mkdtemp(join(tmpdir(), 'amx-topic-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const store = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const before = await store.commit({ graph, expectedRevision: 0 })
  const reference = { runtimeId: 'original-runtime', spaceId: 'display' }
  const server = new AgentMuxControlServer({ socketPath: join(root, 'control.sock'), spatialState: store, coreClients: () => [],
    hostedRuntime: () => ({ call: async (method: string) => {
      if (method !== 'runtime.owner.identity') throw new Error('Unexpected Runtime operation')
      return { owner: { runtimeId: reference.runtimeId, ownerInstanceId: 'instance', protocolVersion: 2,
        processId: process.pid, ctxmux: null, availability: 'connected' } }
    }, assertFence() {} }) as never })
  await server.start()
  onTestFinished(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  onTestFinished(() => rpc.dispose())
  const cold = async () => (await new AgentMuxSpatialStateStore(store.path).read())!
  const cli = (args: string[], input: unknown) => runCompiledObjectCli(['space', ...args], objectCliEnvironment(root), JSON.stringify(input))
  return { store, before, rpc, reference, cold, cli }
}

it('keeps the directory lifecycle with its owner on both public spatial writers', async () => {
  const { graph, zoneId, topicId } = projects()
  const { rpc, before, store, reference, cold } = await open(graph)
  const bytes = await readFile(store.path)
  const { scope, revision } = await readSpaceSnapshot(rpc, reference)
  const zone = scope.zones.find(item => item.zoneId === zoneId)!
  const { projectTopic, ...withoutTopic } = zone
  expect(projectTopic).toEqual({ topicId, title: 'Research' })
  for (const replacement of [withoutTopic, { ...zone, projectTopic: { ...projectTopic!, archived: true } },
    { ...zone, projectTopic: { ...projectTopic!, title: 'Renamed' } }, { ...zone, workspaceId: 'replacement' },
    { ...zone, hostId: 'remote' }, { ...zone, directoryPath: fixturePath('other') }]) {
    await expect(rpc.call('space.apply', { reference, expectedRevision: revision, changes: { zones: [replacement] } })).rejects.toMatchObject(refusal)
    const zones = graph.zones.map(item => item.zoneId === zoneId ? replacement : item)
    await expect(rpc.call('space.commit', { expectedRevision: revision, graph: { ...graph, zones } })).rejects.toMatchObject(refusal)
    expect(await readFile(store.path)).toEqual(bytes)
  }
  const without = { ...graph, zones: graph.zones.filter(item => item.zoneId !== zoneId),
    bindings: graph.bindings.filter(binding => binding.zoneId !== zoneId) }
  await expect(rpc.call('space.commit', { expectedRevision: revision, allowEntityRemoval: true, graph: without })).rejects.toMatchObject(refusal)
  await expect(rpc.call('space.apply', { reference: { ...reference, spaceId: 'original' }, expectedRevision: revision,
    changes: { zones: [{ ...zone, projectTopic: { ...projectTopic!, archived: true } }] } })).rejects.toMatchObject(refusal)
  expect(await cold()).toEqual(before)
  const updated = await rpc.call('space.apply', { reference, expectedRevision: revision, changes: { zones: [{ ...zone, branch: 'next' }] } })
  const archived = await rpc.call('space.project-topic.archive', { spaceId: 'original', topicId,
    expectedRevision: updated.revision, confirmation: 'archive', archived: true })
  const moved = await rpc.call('space.project-topic.transfer', { spaceId: 'original', topicId,
    expectedRevision: archived.revision, confirmation: 'transfer', targetSpaceId: 'display' })
  const saved = await cold()
  expect(saved.revision).toBe(moved.revision)
  expect(saved.graph.zones.find(item => item.zoneId === zoneId)?.branch).toBe('next')
  expect(projectCatalog(saved.graph).topics.find(topic => topic.zoneId === zoneId)).toMatchObject({
    archived: true, ownerSpaceId: 'display', spaceIds: ['display', 'third'] })
  expect(saved.graph.regions).toEqual(graph.regions)
  expect(saved.graph.resources['tab:work']).toEqual(graph.resources['tab:work'])
  await expect(rpc.call('space.commit', { expectedRevision: revision, graph })).rejects.toMatchObject({ code: 'SPATIAL_STATE_CONFLICT' })
  expect(await cold()).toEqual(saved)
})

it('refuses changes to the original Home or directory authority while allowing an independent layout save', async () => {
  const { graph, zoneId, homeId } = projects()
  const { rpc, before, cold, reference } = await open(graph)
  const expectedRevision = before.revision
  for (const [id, replacement] of [[zoneId, { spaceId: 'display' }], [homeId, { ownerSpaceId: 'display' }],
    [homeId, { topicId: mintObjectId() }], [homeId, { contentKind: 'mote' }]] as const) {
    const edited = structuredClone(graph)
    Object.assign(edited.resources['zone:' + id] as object, replacement)
    await expect(rpc.call('space.commit', { expectedRevision, graph: edited })).rejects.toMatchObject(refusal)
  }
  const home = graph.zones.find(zone => zone.zoneId === homeId)!
  await expect(rpc.call('space.apply', { reference, expectedRevision, changes: { zones: [{ ...home, workspaceId: 'other' }] } })).rejects.toMatchObject(refusal)
  const changed = structuredClone(graph)
  changed.spaces[0]!.directoryPath = fixturePath('different/project')
  await expect(rpc.call('space.commit', { expectedRevision, graph: changed })).rejects.toMatchObject(refusal)
  const changedCategory = structuredClone(graph)
  Object.assign(changedCategory.resources['space:original'] as object, { categoryId: mintObjectId() })
  await expect(rpc.call('space.commit', { expectedRevision, graph: changedCategory })).rejects.toMatchObject(refusal)
  expect(await cold()).toEqual(before)
  const layout = structuredClone(graph)
  delete layout.resources['zone:' + homeId]
  delete layout.resources['zone:' + zoneId]
  layout.layouts.repo = createWorkspaceLayout('another-group', ['work'])
  await rpc.call('space.commit', { expectedRevision, graph: layout })
  expect((await cold()).graph).toEqual({ ...graph, layouts: layout.layouts })
})

it('retains unreadable and contradictory descriptors verbatim across a layout edit and refuses replacement', async () => {
  const { graph, zoneId, homeId } = projects()
  graph.resources['zone:' + zoneId] = { workspaceId: 'other', spaceId: 'original', extra: [false, null] }
  const replacement = graph.resources['zone:' + homeId]!
  graph.resources['zone:' + homeId] = ['unrecognized', null]
  const { rpc, before, cold } = await open(graph)
  for (const id of [zoneId, homeId]) {
    const edited = structuredClone(graph)
    edited.resources['zone:' + id] = id === zoneId ? { workspaceId: 'repo', spaceId: 'original' } : replacement
    await expect(rpc.call('space.commit', { expectedRevision: before.revision, graph: edited })).rejects.toMatchObject(refusal)
  }
  const layouts = { repo: createWorkspaceLayout('changed', ['work']) }
  const resources = { ...graph.resources }
  delete resources['zone:' + homeId]
  await rpc.call('space.commit', { expectedRevision: before.revision, graph: { ...graph, layouts, resources } })
  const saved = await cold()
  expect(saved.graph).toEqual({ ...graph, layouts })
  expect((await rpc.call('project.ls', {})).topics).toMatchObject([{ zoneId, ownerSpaceId: null }])
})

it('reports the original Zone and recovery through both compiled CLI commands without a write', async () => {
  const { graph, zoneId } = projects()
  const { cli, before, reference, cold } = await open(graph)
  const edited = structuredClone(graph)
  const zone = edited.zones.find(item => item.zoneId === zoneId)!
  zone.projectTopic!.archived = true
  const revision = String(before.revision)
  for (const result of [
    await cli(['apply', '--runtime', reference.runtimeId, '--space', reference.spaceId, '--revision', revision, '--input', '-'], { zones: [zone] }),
    await cli(['commit', '--revision', revision], edited)
  ]) {
    expect(result.code).toBe(1)
    const error = JSON.parse(result.stderr).error
    expect(error).toMatchObject(refusal)
    expect(error.message).toContain(zoneId)
    expect(error.message).toContain('project ls')
  }
  expect(await cold()).toEqual(before)
})

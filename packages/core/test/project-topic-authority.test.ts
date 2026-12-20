import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { mintObjectId } from '../src/object-id.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { homeZoneId } from '../src/space-identity.js'
import { readSpaceSnapshot } from '../src/space-authority-stream.js'
import { planProjectTopicOwnership } from '../src/project-topic.js'
import { retainProjectTopicAuthority } from '../src/project-topic-authority.js'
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
  resources['zone:' + zoneId] = { workspaceId: 'other', spaceId: 'original' }
  await rpc.call('space.commit', { expectedRevision: before.revision, graph: { ...graph, layouts, resources } })
  const saved = await cold()
  expect(saved.graph).toEqual({ ...graph, layouts })
  expect((await rpc.call('project.ls', {})).topics).toMatchObject([{ zoneId, ownerSpaceId: null }])
})

it.each([{ value: false }, { value: null }, { value: ['opaque'] }])('keeps an opaque Home resource $value when a client sends a partial descriptor', async ({ value }) => {
  const { graph, homeId } = projects()
  const key = 'zone:' + homeId
  graph.resources[key] = value
  const { rpc, before, cold } = await open(graph)
  const resources = { ...graph.resources, [key]: { workspaceId: 'library' } }
  await expect(rpc.call('space.commit', { expectedRevision: before.revision, graph: { ...graph, resources } }))
    .rejects.toMatchObject(refusal)
  expect(await cold()).toEqual(before)
  const layouts = { repo: createWorkspaceLayout('changed', ['work']) }
  await rpc.call('space.commit', { expectedRevision: before.revision, graph: { ...graph, layouts } })
  expect((await cold()).graph).toEqual({ ...graph, layouts })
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

function legacyHome() {
  const { graph, homeId, zoneId } = projects()
  const key = 'zone:' + homeId
  const topicId = mintObjectId()
  const home = { spaceId: 'content', topicId, workspaceId: 'library', contentKind: 'topic', retained: ['original'] }
  graph.resources[key] = home
  graph.bindings = graph.bindings.filter(binding => binding.zoneId !== homeId || binding.spaceId === 'original')
  return { graph, key, home, homeId, topicId, zoneId }
}

it.each(['bind', 'apply', 'commit'] as const)('preserves an implicit Home owner across %s, unbind, reopen and explicit transfer', async method => {
  const { graph, key, home, homeId, topicId } = legacyHome()
  const { store, rpc, reference, before, cold } = await open(graph)
  const binding = { spaceId: 'display', zoneId: homeId }
  const current = async () => (await rpc.call('project.ls', { spaceId: 'display' })).topics.find(topic => topic.zoneId === homeId)
  if (method === 'bind') {
    await rpc.call('space.bind', { binding: { kind: 'zone-space', ...binding } })
  } else if (method === 'apply') {
    const bindings = graph.bindings.filter(item => item.spaceId === 'display')
    await rpc.call('space.apply', { reference, expectedRevision: before.revision, changes: { bindings: [...bindings, binding] } })
  } else {
    await rpc.call('space.commit', { expectedRevision: before.revision, graph: { ...graph, bindings: [...graph.bindings, binding] } })
  }
  expect(await current()).toMatchObject({ topicId, ownerSpaceId: 'original', spaceIds: ['original', 'display'] })
  const shared = await cold()
  expect(shared.graph.resources[key]).toEqual({ ...home, ownerSpaceId: 'original' })
  const original = { kind: 'zone-space' as const, zoneId: homeId, spaceId: 'original' }
  await rpc.call('space.unbind', { binding: original })
  expect(await current()).toMatchObject({ ownerSpaceId: null, spaceIds: ['display'] })
  const detached = await cold()
  expect(detached.graph.resources[key]).toEqual(shared.graph.resources[key])
  await rpc.call('space.bind', { binding: original })
  const resumed = await cold()
  const moved = planProjectTopicOwnership(resumed.graph, { source: 'managed', topicId, zoneId: homeId,
    ownerSpaceId: 'original', targetSpaceId: 'display' })
  await store.commit({ expectedRevision: resumed.revision, graph: moved.graph })
  expect(await current()).toMatchObject({ ownerSpaceId: 'display', spaceIds: ['display'] })
  const saved = await cold()
  expect(saved.graph.resources[key]).toEqual({ ...home, ownerSpaceId: 'display' })
  expect(saved.graph.regions).toEqual(graph.regions)
})

it('does not resolve an ambiguous Home or unclaimed Home by replacing display bindings', async () => {
  const { graph, homeId, key, home } = legacyHome()
  const otherId = homeZoneId('unclaimed')
  graph.zones.push({ ...graph.zones.find(zone => zone.zoneId === homeId)!, zoneId: otherId })
  graph.resources['zone:' + otherId] = { ...home, spaceId: 'unclaimed', topicId: mintObjectId() }
  graph.bindings.push({ spaceId: 'third', zoneId: homeId })
  const { rpc, cold, before, reference } = await open(graph)
  const reordered = { ...graph, bindings: [...graph.bindings].reverse() }
  const { state } = await rpc.call('space.commit', { expectedRevision: before.revision, graph: reordered })
  expect(state.graph.resources[key]).toEqual(home)
  const bindings = reordered.bindings.filter(binding => binding.zoneId !== homeId)
  bindings.push({ spaceId: 'display', zoneId: homeId }, { spaceId: 'display', zoneId: otherId })
  const shared = await rpc.call('space.commit', { expectedRevision: state.revision, graph: { ...graph, bindings } })
  const catalog = projectCatalog((await cold()).graph)
  for (const zoneId of [homeId, otherId])
    expect(catalog.topics.find(topic => topic.zoneId === zoneId)).toMatchObject({ ownerSpaceId: null, spaceIds: ['display'] })
  expect(catalog.projects.find(project => project.spaceId === 'display')!.ownedTopicZoneIds).toEqual([])
  const detached = await rpc.call('space.apply', { reference,
    expectedRevision: shared.state.revision, changes: { bindings: bindings.filter(binding =>
      binding.spaceId === 'display' && binding.zoneId !== homeId && binding.zoneId !== otherId) } })
  const saved = await cold()
  expect(saved.revision).toBe(detached.revision)
  const claim = (zoneId: string) => planProjectTopicOwnership(saved.graph, {
    source: 'managed', ownerSpaceId: null, zoneId, topicId: catalog.topics.find(topic => topic.zoneId === zoneId)!.topicId,
    targetSpaceId: 'display' })
  expect(() => claim(homeId)).toThrowError(expect.objectContaining({ code: 'PROJECT_TOPIC_OWNER_UNKNOWN' }))
  expect(projectCatalog(claim(otherId).graph).topics.find(topic => topic.zoneId === otherId)?.ownerSpaceId).toBe('display')
})

it.each(['home', 'container', 'folder'] as const)('keeps unrelated folder displays across a first claim after multiple category displays (%s)', async kind => {
  const { graph, key, homeId, topicId } = legacyHome()
  if (kind !== 'home') graph.spaces.push({ spaceId: 'content', kind, hostId: 'local', projectId: null,
    name: 'Content', directoryPath: graph.zones.find(zone => zone.zoneId === homeId)!.directoryPath! })
  graph.spaces.push({ spaceId: 'folder', kind: 'folder', hostId: 'local', projectId: 'folder',
    name: 'Folder', directoryPath: fixturePath('folder') })
  graph.bindings = graph.bindings.filter(binding => binding.zoneId !== homeId)
  graph.bindings.push({ spaceId: 'folder', zoneId: homeId })
  const { rpc, before, cold } = await open(graph)
  const displays = ['original', 'display'].map(spaceId => ({ zoneId: homeId, spaceId }))
  const shared = await rpc.call('space.commit', { expectedRevision: before.revision,
    graph: { ...graph, bindings: [...graph.bindings, ...displays] } })
  const original = { source: 'managed' as const, ownerSpaceId: null, zoneId: homeId, topicId, targetSpaceId: 'third' }
  for (const binding of displays) {
    const observation = await rpc.call('project.ls', { spaceId: binding.spaceId })
    expect(observation.topics.find(topic => topic.zoneId === homeId)?.ownerSpaceId).toBeNull()
    expect(observation.projects[0]!.ownedTopicZoneIds).not.toContain(homeId)
    await rpc.call('space.unbind', { binding: { ...binding, kind: 'zone-space' } })
  }
  const restored = await cold()
  expect(restored.graph.bindings).toEqual(before.graph.bindings)
  expect(restored.graph.resources[key]).toEqual(shared.state.graph.resources[key])
  const planned = planProjectTopicOwnership(restored.graph, original)
  expect(projectCatalog(planned.graph).topics.find(topic => topic.zoneId === homeId)).toMatchObject({
    ownerSpaceId: 'third', spaceIds: ['folder', 'third'] })
})

it('cannot turn a disputed claim into an empty Home by dropping all classifications at once', async () => {
  const { graph, key, homeId, topicId } = legacyHome()
  graph.bindings.push({ spaceId: 'third', zoneId: homeId })
  const { rpc, before, cold } = await open(graph)
  await rpc.call('space.commit', { expectedRevision: before.revision,
    graph: { ...graph, bindings: graph.bindings.filter(binding => binding.zoneId !== homeId) } })
  const detached = await cold()
  expect(detached.graph.resources[key]).toMatchObject({ ownerSpaceId: null })
  expect(() => planProjectTopicOwnership(detached.graph, { source: 'managed', ownerSpaceId: null, zoneId: homeId, topicId,
    targetSpaceId: 'third' })).toThrowError(expect.objectContaining({ code: 'PROJECT_TOPIC_OWNER_UNKNOWN' }))
})

it('does not treat the original content address as a free claim when it is also a registered Project', async () => {
  const { graph, key, home, homeId, topicId } = legacyHome()
  const zone = graph.zones.find(item => item.zoneId === homeId)!
  graph.spaces.push({ spaceId: home.spaceId, projectId: 'registered', kind: 'folder', name: 'Registered',
    directoryPath: zone.directoryPath!, hostId: 'local' })
  graph.resources[key] = { ...home, ownerSpaceId: home.spaceId }
  const { rpc, cold } = await open(graph)
  const binding = { kind: 'zone-space' as const, spaceId: home.spaceId, zoneId: homeId }
  await rpc.call('space.bind', { binding })
  const attached = await cold()
  expect(projectCatalog(attached.graph).topics.find(topic => topic.zoneId === homeId)?.ownerSpaceId).toBe(home.spaceId)
  await rpc.call('space.unbind', { binding })
  const detached = await cold()
  expect(detached.graph.resources[key]).toEqual(graph.resources[key])
  expect(projectCatalog(detached.graph).topics.find(topic => topic.zoneId === homeId)?.ownerSpaceId).toBeNull()
  expect(() => planProjectTopicOwnership(detached.graph, { source: 'managed', ownerSpaceId: null, zoneId: homeId, topicId,
    targetSpaceId: 'original' })).toThrowError(expect.objectContaining({ code: 'PROJECT_TOPIC_OWNER_UNKNOWN' }))
})

it('keeps the first claim when using the content Space as owner would grant a folder management rights', async () => {
  const { graph, home, homeId, topicId } = legacyHome()
  const zone = graph.zones.find(item => item.zoneId === homeId)!
  graph.spaces.push({ spaceId: home.spaceId, projectId: 'registered', kind: 'folder', name: 'Registered',
    directoryPath: zone.directoryPath!, hostId: 'local' })
  graph.bindings = graph.bindings.filter(binding => binding.zoneId !== homeId)
  graph.bindings.push({ spaceId: home.spaceId, zoneId: homeId })
  const { rpc, before, cold, store } = await open(graph)
  const binding = { kind: 'zone-space' as const, spaceId: 'display', zoneId: homeId }
  await expect(rpc.call('space.bind', { binding })).rejects.toMatchObject(refusal)
  expect(await cold()).toEqual(before)
  const claimed = planProjectTopicOwnership(graph, { source: 'managed', ownerSpaceId: null, topicId, zoneId: homeId,
    targetSpaceId: 'original' })
  await store.commit({ expectedRevision: before.revision, graph: claimed.graph })
  await rpc.call('space.bind', { binding })
  expect(projectCatalog((await cold()).graph).topics.find(topic => topic.zoneId === homeId)).toMatchObject({
    ownerSpaceId: 'original', spaceIds: [home.spaceId, 'original', 'display'] })
})

it.each([1, 512])('checks only the original Home before registering a description beside %i unrelated Topics', count => {
  const { graph, homeId, key, home, topicId } = legacyHome()
  const zone = graph.zones.find(item => item.zoneId === homeId)!
  graph.resources[key] = { ...home, ownerSpaceId: home.spaceId }
  const description = { spaceId: home.spaceId, hostId: 'local', directoryPath: zone.directoryPath!,
    categoryId: mintObjectId(), title: 'Library', revision: null }
  let unrelatedReads = 0
  for (let index = 0; index < count; index++) {
    const spaceId = 'neighbor-' + index, zoneId = homeZoneId(spaceId)
    graph.zones.push({ ...zone, zoneId })
    graph.bindings.push({ zoneId, spaceId: 'display' })
    Object.defineProperty(graph.resources, 'zone:' + zoneId, {
      get() { unrelatedReads++; return { ...home, spaceId, topicId: spaceId } }
    })
  }
  expect(() => registerProjectDescription(graph, description)).toThrowError(expect.objectContaining(refusal))
  expect(graph.spaces.some(space => space.spaceId === home.spaceId)).toBe(false)
  expect(graph.resources['space:' + home.spaceId]).toBeUndefined()
  expect(registerProjectDescription(graph, { ...description, spaceId: 'independent', directoryPath: fixturePath('independent') })).toBe(true)
  expect(unrelatedReads).toBe(0)
  const origin = { source: 'managed' as const, ownerSpaceId: null, zoneId: homeId, topicId }
  const claimed = planProjectTopicOwnership(graph, { ...origin, targetSpaceId: 'original' }).graph
  expect(registerProjectDescription(claimed, description)).toBe(true)
  const moved = planProjectTopicOwnership(claimed, { ...origin, ownerSpaceId: 'original', targetSpaceId: home.spaceId }).graph
  expect(registerProjectDescription(moved, { ...description, title: 'Renamed' })).toBe(true)
  expect(projectCatalog(moved).topics.find(topic => topic.zoneId === homeId)?.ownerSpaceId).toBe(home.spaceId)
})

it('keeps a legacy directory owner when the last display is exchanged through the compiled CLI', async () => {
  const { graph, zoneId, topicId } = projects()
  delete graph.resources['zone:' + zoneId]
  graph.bindings = graph.bindings.filter(item => item.zoneId !== zoneId || item.spaceId === 'original')
  const { cli, rpc, cold, before } = await open(graph)
  const bindings = graph.bindings.map(item => item.zoneId === zoneId ? { spaceId: 'display', zoneId } : item)
  const result = await cli(['commit', '--revision', String(before.revision)], { ...graph, bindings })
  expect(result.code, result.stderr).toBe(0)
  const saved = await cold()
  expect(projectCatalog(saved.graph).topics.find(topic => topic.zoneId === zoneId)).toMatchObject({ ownerSpaceId: null, spaceIds: ['display'] })
  await expect(rpc.call('space.project-topic.rename', { topicId, spaceId: 'display', title: 'Other', expectedRevision: saved.revision }))
    .rejects.toMatchObject({ code: 'PROJECT_TOPIC_OWNER_UNKNOWN' })
  expect(await cold()).toEqual(saved)
})

it('keeps a binding change linear across old Homes without visiting drafts, Sessions or unrelated documents', () => {
  const { graph, home, homeId } = legacyHome()
  const template = graph.zones.find(zone => zone.zoneId === homeId)!
  const ids = Array.from({ length: 512 }, (_, index) => 'legacy-' + index)
  for (const spaceId of ids) {
    const zoneId = homeZoneId(spaceId)
    graph.zones.push({ ...template, zoneId })
    graph.resources['zone:' + zoneId] = { ...home, spaceId, topicId: spaceId }
    graph.bindings.push({ zoneId, spaceId: 'original' })
  }
  const next = structuredClone(graph)
  for (const spaceId of ids) next.bindings.push({ zoneId: homeZoneId(spaceId), spaceId: 'display' })
  let reads = 0
  for (const observed of [graph, next]) {
    for (const binding of observed.bindings) {
      const { zoneId } = binding
      Object.defineProperty(binding, 'zoneId', { get() { reads++; return zoneId } })
    }
    for (const key of ['tabs', 'regions', 'layouts', 'tabLayouts'])
      Object.defineProperty(observed, key, { get() { throw new Error('Unrelated workface read') } })
    Object.defineProperty(observed.resources, 'unrelated', { enumerable: true, get() { throw new Error('Unrelated document read') } })
  }
  retainProjectTopicAuthority(graph, next)
  expect(reads).toBeLessThanOrEqual(4 * (graph.bindings.length + next.bindings.length))
  for (const spaceId of ids) {
    const key = 'zone:' + homeZoneId(spaceId)
    expect(next.resources[key]).toMatchObject({ ownerSpaceId: 'original', retained: ['original'] })
    expect(graph.resources[key]).not.toHaveProperty('ownerSpaceId')
  }
})

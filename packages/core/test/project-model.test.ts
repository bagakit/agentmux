import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { mintObjectId } from '../src/object-id.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { directoryIdentity, homeZoneId } from '../src/space-identity.js'
import { legacyProjectLinksResourceKey } from '../src/public-rpc-project-links.js'
import { addProjectTopic, mergeProjectSpace, planProjectTopicMutation, planProjectTopicOwnership, projectCatalog, projectTopicZoneId, projectZoneTopic,
  type AgentMuxSpatialGraph, type SpatialJson } from '../src/spatial-graph.js'
import { AgentMuxSpatialStateStore } from '../src/spatial-state.js'
import { fixturePath } from './helpers/fixture-values.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

function mixedGraph() {
  const hostId = 'local'
  const directoryPath = fixturePath('library')
  const spaceId = directoryIdentity(hostId, directoryPath)
  const category = { spaceId, hostId, directoryPath, categoryId: 'original-category', kind: 'topic-category', title: 'Library' }
  const contentPath = fixturePath('collection/article')
  const contentId = directoryIdentity(hostId, contentPath)
  const homeId = homeZoneId(contentId)
  const directory = fixturePath('repository')
  const folderId = directoryIdentity(hostId, directory)
  const sourceZoneId = mintObjectId()
  const topicId = mintObjectId()
  const home = { spaceId: contentId, workspaceId: 'collection', contentKind: 'topic', topicId }
  const graph: AgentMuxSpatialGraph = {
    spaces: [
      { spaceId, hostId, directoryPath, kind: 'container', name: 'Library', projectId: null },
      { spaceId: folderId, hostId, directoryPath: directory, kind: 'folder', name: 'Source', projectId: 'repo' }
    ],
    zones: [
      { zoneId: homeId, hostId, directoryPath: contentPath, branch: null, workspaceId: home.workspaceId, kind: 'home' },
      { zoneId: sourceZoneId, hostId, directoryPath: directory, branch: null, workspaceId: 'repo', kind: 'directory' }
    ],
    bindings: [{ spaceId, zoneId: homeId }, { spaceId: folderId, zoneId: homeId },
      { spaceId: folderId, zoneId: sourceZoneId }, { spaceId, zoneId: sourceZoneId }],
    resources: { ['space:' + spaceId]: category, ['zone:' + homeId]: home, retained: { draft: 'keep' } },
    tabs: [], regions: [], layouts: {}, tabLayouts: {}
  }
  const create = { spaceId, sourceZoneId, title: 'Glossary', topicId: mintObjectId(), expectedRevision: 1 }
  return { graph, create, spaceId, folderId, homeId, home, category, sourceZoneId }
}

async function openGraph(graph: AgentMuxSpatialGraph) {
  const root = await mkdtemp(join(tmpdir(), 'amx-project-model-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'spatial.json')
  const store = new AgentMuxSpatialStateStore(path)
  await store.commit({ expectedRevision: 0, graph })
  return { store, path, root }
}

it('projects both kinds of Topic once with original resource identities and verified Host metadata', () => {
  const { graph, create, spaceId, folderId, homeId, home, sourceZoneId } = mixedGraph()
  const saved = addProjectTopic(graph, create)
  const before = structuredClone(saved)
  const zoneId = projectTopicZoneId(create.topicId)
  const { projects, topics } = projectCatalog(saved, new Map([[homeId, { topicId: home.topicId, title: 'Article', archived: true }]]))
  expect(projects).toMatchObject([
    { spaceId, categoryId: 'original-category', zoneIds: [homeId, sourceZoneId, zoneId], topicZoneIds: [homeId, zoneId],
      directoryZoneIds: [sourceZoneId, zoneId], ownedTopicZoneIds: [homeId, zoneId] },
    { spaceId: folderId, projectId: 'repo', zoneIds: [homeId, sourceZoneId], topicZoneIds: [homeId],
      directoryZoneIds: [sourceZoneId], ownedTopicZoneIds: [] }
  ])
  expect(topics).toMatchObject([
    { topicId: home.topicId, zoneId: homeId, ownerSpaceId: spaceId, spaceIds: [spaceId, folderId],
      source: 'managed', title: 'Article', archived: true, workspaceId: home.workspaceId, directoryPath: graph.zones[0]!.directoryPath },
    { topicId: create.topicId, zoneId, ownerSpaceId: spaceId, spaceIds: [spaceId],
      source: 'directory', title: create.title, archived: false, workspaceId: 'repo', directoryPath: graph.zones[1]!.directoryPath }
  ])
  const changed = new Map([[homeId, { topicId: mintObjectId(), title: 'Another' }]])
  expect(projectCatalog(saved, changed).topics[0]).toMatchObject({ title: null, archived: null })
  expect(saved).toEqual(before)
})

it('addresses historical and shared working materials by original Zone, never by title or displayed project', () => {
  const { graph, create, homeId, home, folderId } = mixedGraph()
  graph.resources['zone:' + homeId] = { ...home, topicId: 'view:quality-0' }
  const saved = addProjectTopic(graph, create)
  const zone = saved.zones.find(value => value.projectTopic)!
  const historical = { path: '.', overview: 'topic.md', template: false }
  const path = '.amux/topics/' + create.topicId
  const folder = { path, overview: path + '/README.md', template: true }
  expect(projectCatalog(saved).topics.map(item => item.materials)).toEqual([historical, folder])
  expect(projectZoneTopic(saved, saved.zones[0]!)).toMatchObject({ topicId: 'view:quality-0', materials: historical })
  const renamed = planProjectTopicMutation(saved, { spaceId: create.spaceId, topicId: create.topicId,
    expectedRevision: create.expectedRevision, title: 'Moved' }).graph
  const moved = planProjectTopicOwnership(renamed, { source: 'directory', ownerSpaceId: create.spaceId,
    targetSpaceId: folderId, topicId: create.topicId, zoneId: zone.zoneId }).graph
  expect(projectZoneTopic(moved, zone)).toMatchObject({ title: 'Moved', ownerSpaceId: folderId, materials: folder })
})

it('keeps neighboring Topic addresses when one original directory or identity is unknown', () => {
  const { graph, create } = mixedGraph()
  const saved = addProjectTopic(graph, create)
  const home = saved.zones[0]!, zone = saved.zones.find(value => value.projectTopic)!
  const directory = projectZoneTopic(saved, zone)!.materials
  for (const missing of [{ kind: 'unknown' as const }, { directoryPath: null }, { hostId: null }]) {
    const changed = { ...saved, zones: [{ ...home, ...missing }, zone] }
    expect(projectCatalog(changed).topics.map(item => item.materials)).toEqual([null, directory])
  }
  const invalid = { ...zone, projectTopic: { title: 'Legacy', topicId: '../other' } }
  const changed = { ...saved, zones: [home, invalid] }
  expect(projectZoneTopic(changed, invalid)?.materials).toBeNull()
  expect(projectCatalog(changed).topics.map(item => item.materials)).toEqual([
    { path: '.', overview: 'topic.md', template: false }, null
  ])
})

it('combines only the same Project and checks an explicit Home owner before any legacy inference', () => {
  const { graph, spaceId, folderId, homeId, home, category, sourceZoneId } = mixedGraph()
  const container = graph.spaces[0]!
  const folder = { ...container, kind: 'folder' as const, name: 'Filesystem label', projectId: 'project' }
  const merged = mergeProjectSpace(container, folder)
  expect(merged).toEqual({ ...folder, name: container.name })
  expect(mergeProjectSpace(folder, container)).toEqual(merged)
  expect(mergeProjectSpace(merged, { ...merged, projectId: null })).toEqual(merged)
  for (const change of [{ spaceId: folderId }, { hostId: 'other' }, { directoryPath: fixturePath('other') }, { topicId: home.topicId }, { kind: 'mote' as const }])
    expect(() => mergeProjectSpace(folder, { ...container, ...change })).toThrowError(expect.objectContaining({ code: 'SPACE_RESOURCE_CHANGED' }))
  graph.spaces[0] = merged
  expect(projectCatalog(graph).projects[0]).toMatchObject({ spaceId, categoryId: category.categoryId, projectId: folder.projectId,
    ownedTopicZoneIds: [homeId], directoryZoneIds: [sourceZoneId] })
  const current = () => projectZoneTopic(graph, graph.zones[0]!)!
  const key = 'zone:' + homeId
  for (const ownerSpaceId of [null, '', 'missing']) {
    graph.resources[key] = { ...home, ownerSpaceId }
    expect(current()).toMatchObject({ ownerSpaceId: null, spaceIds: [spaceId, folderId] })
  }
  graph.resources[key] = { ...home, ownerSpaceId: folderId }
  expect(current().ownerSpaceId).toBe(folderId)
  graph.spaces[1]!.hostId = 'remote'
  expect(current().ownerSpaceId).toBeNull()
  expect(projectCatalog(graph).projects[1]).toMatchObject({ directoryZoneIds: [], ownedTopicZoneIds: [] })
  graph.spaces[1]!.hostId = category.hostId
  graph.bindings = graph.bindings.filter(b => b.zoneId !== homeId || b.spaceId !== folderId)
  expect(current()).toMatchObject({ ownerSpaceId: null, spaceIds: [spaceId] })
  graph.resources[key] = home
  expect(current().ownerSpaceId).toBe(spaceId)
})

it('keeps the original Topic address through a missing observation without claiming an owner', () => {
  const { graph, homeId, home, spaceId, category } = mixedGraph()
  const zone = graph.zones[0]!
  graph.spaces.push({ ...graph.spaces[0]!, spaceId: home.spaceId, kind: 'topic', topicId: 'original-id', directoryPath: zone.directoryPath! })
  const { topicId: _, ...oldOrigin } = home
  graph.resources['zone:' + homeId] = oldOrigin
  graph.zones[0] = { ...zone, kind: 'unknown', hostId: null, directoryPath: null }
  expect(projectZoneTopic(graph, zone)).toMatchObject({ topicId: 'original-id', ownerSpaceId: null, zoneId: homeId, hostId: null })
  graph.resources['zone:' + homeId] = home
  expect(projectZoneTopic(graph, zone)).toBeUndefined()
  graph.spaces[2]!.topicId = home.topicId
  graph.spaces[2]!.kind = 'mote'
  expect(projectZoneTopic(graph, zone)).toBeUndefined()
  graph.spaces.pop()
  graph.resources['zone:' + homeId] = { ...home, contentKind: 'mote' }
  expect(projectCatalog(graph).topics).toEqual([])
  graph.resources['zone:' + homeId] = { ...home, topicId: 'broken\nrecord' }
  expect(projectCatalog(graph).topics).toEqual([])
  graph.resources['zone:' + homeId] = { ...home, spaceId }
  expect(projectCatalog(graph).topics).toEqual([])
  graph.resources['zone:' + homeId] = { ...home, workspaceId: 'elsewhere' }
  expect(projectCatalog(graph).topics).toEqual([])
  graph.resources['zone:' + homeId] = home
  graph.resources['space:' + spaceId] = { ...category, hostId: 'elsewhere' }
  graph.spaces[1]!.projectId = null
  expect(projectCatalog(graph)).toMatchObject({ projects: [], topics: [{ spaceIds: [], ownerSpaceId: null }] })
})

it('distinguishes a first Home assignment from a disputed owner at the exact Topic Zone', () => {
  const { graph, home, homeId, spaceId, folderId, category } = mixedGraph()
  const request = { source: 'managed' as const, topicId: home.topicId, zoneId: homeId, ownerSpaceId: spaceId, targetSpaceId: folderId }
  const first = { ...request, ownerSpaceId: null }
  const unknown = expect.objectContaining({ code: 'PROJECT_TOPIC_OWNER_UNKNOWN' })
  for (const change of [{ topicId: mintObjectId() }, { source: 'directory' as const }, { ownerSpaceId: folderId }])
    expect(() => planProjectTopicOwnership(graph, { ...request, ...change })).toThrowError(unknown)
  expect(() => planProjectTopicOwnership(graph, first)).toThrowError(unknown)
  const key = 'zone:' + homeId
  const second = 'space:' + folderId
  graph.resources[second] = { ...category, spaceId: folderId, categoryId: 'second', directoryPath: graph.spaces[1]!.directoryPath }
  expect(projectCatalog(graph).topics[0]!.ownerSpaceId).toBeNull()
  expect(() => planProjectTopicOwnership(graph, first)).toThrowError(unknown)
  delete graph.resources[second]
  graph.bindings = graph.bindings.filter(b => b.zoneId !== homeId || b.spaceId !== spaceId)
  graph.resources[key] = { ...home, ownerSpaceId: spaceId }
  expect(projectCatalog(graph).topics[0]!.ownerSpaceId).toBeNull()
  expect(() => planProjectTopicOwnership(graph, first)).toThrowError(unknown)
  graph.resources[key] = home
  const assigned = planProjectTopicOwnership(graph, first).graph
  expect(assigned).toEqual({ ...graph, resources: { ...graph.resources, [key]: { ...home, ownerSpaceId: folderId } } })
  expect(projectCatalog(assigned).topics[0]).toMatchObject({ ownerSpaceId: folderId, spaceIds: [folderId] })
  expect(planProjectTopicOwnership(assigned, { ...request, ownerSpaceId: folderId }).graph).toEqual(assigned)
  expect(() => planProjectTopicOwnership(assigned, request)).toThrowError(unknown)
  expect(graph.resources[key]).toEqual(home)
})

it('rechecks every owner candidate at one Zone without returning unrelated drafts or granting a display binding control', async () => {
  const { graph, homeId, spaceId, folderId, category } = mixedGraph()
  const second = { ...category, categoryId: 'second-category', spaceId: 'second', directoryPath: fixturePath('second') }
  graph.spaces.push({ ...graph.spaces[0]!, spaceId: second.spaceId, directoryPath: second.directoryPath })
  graph.resources['space:' + second.spaceId] = second
  graph.bindings.push({ zoneId: homeId, spaceId: second.spaceId })
  const { store } = await openGraph(graph)
  const point = (await store.readProjectZone(homeId, folderId))!
  expect(projectCatalog(point).topics).toEqual(projectCatalog(graph).topics)
  expect(projectCatalog(point).topics[0]).toMatchObject({ ownerSpaceId: null, spaceIds: [spaceId, folderId, second.spaceId] })
  expect(point.zones).toEqual([graph.zones[0]])
  expect(Object.keys(point.resources).sort()).toEqual(['zone:' + homeId, 'space:' + second.spaceId, 'space:' + spaceId].sort())
  point.zones[0]!.directoryPath = null
  point.bindings.pop()
  expect((await store.readProjectZone(homeId, folderId))!.zones).toEqual([graph.zones[0]])
  expect(await store.readProjectZone('absent', folderId)).toMatchObject({ zones: [], bindings: [], resources: {} })
  const next = structuredClone(graph)
  next.bindings.pop()
  await store.commit({ expectedRevision: 1, graph: next })
  expect(projectCatalog((await store.readProjectZone(homeId, folderId))!).topics[0]!.ownerSpaceId).toBe(spaceId)
})

it('commits an existing-directory Topic across both Projects without changing managed content', async () => {
  const { graph, create, spaceId, folderId, home, homeId } = mixedGraph()
  const { store, path, root } = await openGraph(graph)
  const server = new AgentMuxControlServer({ socketPath: join(root, 'control.sock'), coreClients: () => [], spatialState: store })
  await server.start()
  cleanup.push(() => server.stop())
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanup.push(() => client.dispose())
  await expect(client.call('space.project-topic.create', { ...create, topicId: home.topicId }))
    .rejects.toMatchObject({ code: 'SPACE_TARGET_CHANGED' })
  await expect(client.call('space.project-topic.rename', { spaceId, topicId: home.topicId, expectedRevision: 1, title: 'Conflicting' }))
    .rejects.toMatchObject({ code: 'PROJECT_TOPIC_OWNER_UNKNOWN' })
  const created = await client.call('space.project-topic.create', create)
  const { topicId, zoneId } = created
  const renamed = await client.call('space.project-topic.rename', { spaceId, topicId, expectedRevision: created.revision, title: 'Terms' })
  const archived = await client.call('space.project-topic.archive', {
    spaceId, topicId, expectedRevision: renamed.revision, archived: true, confirmation: 'archive'
  })
  const transfer = { spaceId, topicId, targetSpaceId: folderId, confirmation: 'transfer' as const }
  const moved = await client.call('space.project-topic.transfer', { ...transfer, expectedRevision: archived.revision })
  const reopened = new AgentMuxSpatialStateStore(path)
  const point = await reopened.readProjectZone(zoneId, folderId)
  expect(projectCatalog(point!).topics).toMatchObject([{ topicId, zoneId, archived: true, ownerSpaceId: folderId, title: 'Terms' }])
  const back = await client.call('space.project-topic.transfer', {
    ...transfer, spaceId: folderId, targetSpaceId: spaceId, expectedRevision: moved.revision
  })
  const restored = await client.call('space.project-topic.archive', {
    spaceId, topicId, expectedRevision: back.revision, archived: false, confirmation: 'archive'
  })
  await client.call('space.project-topic.delete', { spaceId, topicId, expectedRevision: restored.revision, confirmation: 'delete' })
  const saved = (await reopened.read())!.graph
  expect(projectCatalog(saved).topics).toEqual(projectCatalog(graph).topics)
  expect(saved.resources['zone:' + homeId]).toEqual(home)
  expect(saved.zones).toEqual([...graph.zones, { ...graph.zones[1], zoneId }])
})

it('transfers to an existing display only on confirmation, retaining other references and the original workface', async () => {
  const { graph, create, spaceId, folderId } = mixedGraph()
  const saved = addProjectTopic(graph, create)
  const zoneId = projectTopicZoneId(create.topicId), third = 'also-displayed'
  saved.spaces.push({ ...saved.spaces[1]!, spaceId: third, projectId: third })
  saved.bindings.push({ spaceId: folderId, zoneId }, { spaceId: third, zoneId })
  saved.tabs.push({ tabId: 'tab', zoneId, workspaceId: 'repo', name: 'Original', regionIds: ['pane'] })
  saved.regions.push({ regionId: 'pane', tabId: 'tab', kind: 'agent', agentSessionId: 'original-session', runId: 'original-run',
    execution: { hostId: 'local', cwd: fixturePath('original') } })
  const move = { topicId: create.topicId, spaceId, targetSpaceId: folderId, expectedRevision: create.expectedRevision }
  expect(() => planProjectTopicMutation(saved, { ...move, confirmation: undefined } as never))
    .toThrowError(expect.objectContaining({ code: 'PROJECT_TOPIC_CONFIRMATION_REQUIRED' }))
  const disputed = structuredClone(saved)
  for (const [i, id] of [spaceId, folderId].entries()) {
    const query = { spaceId: id, topicZoneId: zoneId }
    disputed.resources[legacyProjectLinksResourceKey(query)] = { ...query, revision: i + 1, links: [] }
  }
  expect(() => planProjectTopicMutation(disputed, { ...move, confirmation: 'transfer' }))
    .toThrowError(expect.objectContaining({ code: 'PROJECT_TOPIC_TARGET_CHANGED' }))
  const { store, path, root } = await openGraph(saved)
  const server = new AgentMuxControlServer({ socketPath: join(root, 'transfer.sock'), coreClients: () => [], spatialState: store })
  await server.start()
  cleanup.push(() => server.stop())
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanup.push(() => client.dispose())
  const receipt = await client.call('space.project-topic.transfer', { ...move, confirmation: 'transfer' })
  expect(receipt).toMatchObject({ previousSpaceId: spaceId, spaceId: folderId, zoneId })
  const after = (await new AgentMuxSpatialStateStore(path).read())!.graph
  expect(after.bindings).toEqual(saved.bindings.filter(b => b.zoneId !== zoneId || b.spaceId !== spaceId))
  expect(after.tabs).toEqual(saved.tabs)
  expect(after.regions).toEqual(saved.regions)
  expect(projectCatalog(after).topics.find(t => t.zoneId === zoneId)).toMatchObject({ ownerSpaceId: folderId, spaceIds: [folderId, third] })
})

it('distinguishes resource ownership from a display binding and refuses contradictory identity updates', () => {
  const { graph, create, spaceId, folderId, homeId, category } = mixedGraph()
  const saved = addProjectTopic(graph, create)
  const zoneId = projectTopicZoneId(create.topicId)
  const key = 'zone:' + zoneId
  const rename = { spaceId, topicId: create.topicId, expectedRevision: 2, title: 'New' }
  const unknown = { code: 'PROJECT_TOPIC_OWNER_UNKNOWN' }
  saved.bindings.push({ spaceId: folderId, zoneId })
  expect(() => planProjectTopicMutation(saved, { ...rename, spaceId: folderId })).toThrowError(expect.objectContaining(unknown))
  expect(planProjectTopicMutation(saved, rename).receipt.title).toBe(rename.title)
  const valid = saved.resources[key] as Record<string, SpatialJson>
  saved.bindings.pop()
  for (const invalid of [false, null, { workspaceId: 'repo' }, { ...valid, workspaceId: 'other' },
    { ...valid, spaceId: 'missing' }, { ...valid, directoryPath: fixturePath('other') }, { ...valid, contentKind: 'topic' }]) {
    saved.resources[key] = invalid
    expect(() => planProjectTopicMutation(saved, rename)).toThrowError(expect.objectContaining(unknown))
  }
  delete saved.resources[key]
  saved.bindings.push({ spaceId: 'unresolved', zoneId })
  expect(() => planProjectTopicMutation(saved, rename)).toThrowError(expect.objectContaining(unknown))
  saved.bindings.pop()
  const moved = planProjectTopicMutation(saved, { spaceId, topicId: create.topicId,
    expectedRevision: 2, targetSpaceId: folderId, confirmation: 'transfer' })
  expect(moved.graph.resources[key]).toMatchObject({ spaceId: folderId, workspaceId: 'repo' })
  expect(() => addProjectTopic(graph, { ...create, sourceZoneId: homeId })).toThrowError(expect.objectContaining({ code: 'SPACE_RESOURCE_UNKNOWN' }))
  graph.zones[1]!.hostId = 'another'
  expect(() => addProjectTopic(graph, create)).toThrowError(expect.objectContaining({ code: 'SPACE_RESOURCE_UNKNOWN' }))
  graph.zones[1]!.hostId = category.hostId
  graph.resources['space:' + spaceId] = { ...category, directoryPath: fixturePath('other') }
  expect(() => addProjectTopic(graph, create)).toThrowError(expect.objectContaining({ code: 'SPACE_RESOURCE_UNKNOWN' }))
})

it('projects a large binding set linearly without inspecting unrelated layout or resource documents', () => {
  const { graph, sourceZoneId, folderId } = mixedGraph()
  const count = 512
  let reads = 0
  for (let i = 0; i < count; i++) {
    const zoneId = sourceZoneId + i
    graph.zones.push({ ...graph.zones[1]!, zoneId })
    graph.bindings.push({ spaceId: folderId, get zoneId() { reads++; return zoneId } })
  }
  Object.defineProperty(graph, 'tabs', { get() { throw new Error('Unexpected workface read') } })
  Object.defineProperty(graph.resources, 'unrelated', { enumerable: true, get() { throw new Error('Unexpected resource read') } })
  const catalog = projectCatalog(graph)
  expect(catalog.projects[1]!.zoneIds).toHaveLength(count + 2)
  expect(reads).toBeLessThanOrEqual(2 * count)
})

it.each(['managed', 'directory'] as const)('plans a %s transfer without traversing unrelated workfaces or multiplying binding reads', source => {
  const { graph, create, home, homeId, spaceId, folderId } = mixedGraph()
  const current = addProjectTopic(graph, create)
  const topicId = source === 'managed' ? home.topicId : create.topicId
  const zoneId = source === 'managed' ? homeId : projectTopicZoneId(topicId)
  const count = 512
  let reads = 0
  for (let i = 0; i < count; i++) {
    const unrelated = 'other-' + i
    current.bindings.push({ spaceId, get zoneId() { reads++; return unrelated } })
    current.tabs.push({ tabId: unrelated, workspaceId: 'repo', get zoneId(): string { throw new Error('Unexpected Tab scan') },
      name: null, regionIds: [] })
  }
  const moved = planProjectTopicOwnership(current, { source, topicId, zoneId, ownerSpaceId: spaceId, targetSpaceId: folderId }).graph
  expect(reads).toBeLessThanOrEqual(count * 3)
  expect(moved.bindings.filter(b => b.zoneId === zoneId)).toEqual([{ zoneId, spaceId: folderId }])
  expect(moved.bindings.filter(b => b.zoneId !== zoneId)).toEqual(current.bindings.filter(b => b.zoneId !== zoneId))
  expect(moved.tabs).toBe(current.tabs)
  expect(projectCatalog(moved).topics.find(topic => topic.zoneId === zoneId)?.ownerSpaceId).toBe(folderId)
})

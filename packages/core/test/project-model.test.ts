import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { mintObjectId } from '../src/object-id.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { directoryIdentity, homeZoneId } from '../src/space-identity.js'
import { addProjectTopic, planProjectTopicMutation, projectCatalog, projectTopicZoneId, projectZoneTopic,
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
    { spaceId, categoryId: 'original-category', zoneIds: [homeId, sourceZoneId, zoneId], topicZoneIds: [homeId, zoneId] },
    { spaceId: folderId, zoneIds: [homeId, sourceZoneId], topicZoneIds: [homeId] }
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

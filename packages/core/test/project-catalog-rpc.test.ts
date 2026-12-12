import { expect, it, onTestFinished, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxSpatialStateStore } from '../src/spatial-state.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { parseRpcNativeResult } from '../src/rpc-native-codec.js'
import { INBOX_CATEGORY_ID, projectDescription } from '../src/spatial-graph.js'
import { homeZoneId } from '../src/space-identity.js'
import { mintObjectId } from '../src/object-id.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'projects-'))
  const store = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const server = new AgentMuxControlServer({ socketPath: join(root, 'control.sock'), coreClients: () => [], spatialState: store })
  await server.start()
  onTestFinished(async () => { await server.stop(); await rm(root, { recursive: true, force: true }) })
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  onTestFinished(() => client.dispose())
  return { root, store, client }
}

it('projects Inbox only for the default identity and keeps the saved graph unchanged on reads', async () => {
  const { root, store, client } = await fixture()
  const projects = [INBOX_CATEGORY_ID, mintObjectId()].map(categoryId => ({
    categoryId, spaceId: mintObjectId(), hostId: 'local', directoryPath: join(root, categoryId), title: '未分类'
  }))
  const original = await store.commit({ expectedRevision: 0, graph: {
    spaces: projects.map(({ spaceId, hostId, directoryPath, title }) => ({ spaceId, hostId, directoryPath, name: title,
      kind: 'container', projectId: null })),
    resources: Object.fromEntries(projects.map(project => ['space:' + project.spaceId, { ...project, kind: 'topic-category' }])),
    zones: [], bindings: [], tabs: [], regions: [], layouts: {}, tabLayouts: {}
  } })
  const result = await client.call('project.ls', {})
  expect(result.projects.map(project => project.name)).toEqual(['Inbox', '未分类'])
  const { graph } = original
  expect(graph.spaces.map(space => projectDescription(graph, space)?.title)).toEqual(['Inbox', '未分类'])
  const command = await runCompiledObjectCli(['project', 'ls'], objectCliEnvironment(root))
  expect(command.code, command.stderr).toBe(0)
  expect(JSON.parse(command.stdout).result).toEqual(result)
  expect(await store.read()).toEqual(original)
  const inbox = graph.spaces[0]!
  inbox.name = 'Personal notes'
  Object.assign(graph.resources['space:' + inbox.spaceId]!, { title: inbox.name })
  await store.commit({ graph, expectedRevision: original.revision })
  expect((await client.call('project.ls', { spaceId: inbox.spaceId })).projects).toMatchObject([{ name: inbox.name }])
  expect(projectDescription(graph, inbox)?.title).toBe(inbox.name)
})

it('reads both Project origins from the same revision through RPC and the compiled CLI', async () => {
  const { root, store, client } = await fixture()
  await expect(client.call('project.ls', {})).resolves.toEqual({ revision: null, projects: [], topics: [] })
  const hostId = 'local', workspaceId = 'original', directoryPath = join(root, 'research')
  const topicId = mintObjectId(), spaceId = mintObjectId(), zoneId = homeZoneId(spaceId)
  const project = { spaceId: 'notes', name: 'Notes', hostId, directoryPath: join(root, 'notes') }
  const folder = { spaceId: 'repo', name: 'Code', hostId, directoryPath }
  const first = await store.commit({ expectedRevision: 0, graph: {
    spaces: [{ ...project, kind: 'container', projectId: null }, { ...folder, kind: 'folder', projectId: folder.spaceId },
      { spaceId, hostId, name: 'Original', kind: 'topic', projectId: null, topicId, directoryPath }],
    zones: [{ zoneId, workspaceId, hostId, directoryPath, kind: 'home', branch: null },
      { zoneId: 'repo-zone', workspaceId, hostId, directoryPath, kind: 'directory', branch: null }],
    bindings: [{ spaceId, zoneId }, { spaceId: project.spaceId, zoneId }, { spaceId: folder.spaceId, zoneId },
      { spaceId: folder.spaceId, zoneId: 'repo-zone' }],
    tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: {
      'space:notes': { ...project, title: project.name, kind: 'topic-category', categoryId: 'library' },
      ['zone:' + zoneId]: { workspaceId, spaceId, topicId, contentKind: 'topic' }
    }
  } })
  const directory = await client.call('space.project-topic.create', {
    spaceId: folder.spaceId, sourceZoneId: 'repo-zone', expectedRevision: first.revision, topicId: mintObjectId(), title: 'Index'
  })
  const before = await store.read()
  const result = await client.call('project.ls', {})
  expect(result.revision).toBe(directory.revision)
  expect(result.projects.map(value => value.spaceId).sort()).toEqual(['notes', 'repo'])
  expect(result.topics).toHaveLength(2)
  expect(result.topics).toContainEqual(expect.objectContaining({ zoneId, topicId, source: 'managed', ownerSpaceId: 'notes', title: null }))
  expect(result.topics).toContainEqual(expect.objectContaining({ zoneId: directory.zoneId, source: 'directory', ownerSpaceId: 'repo', title: 'Index' }))
  const request = { materials: true }
  const detailed = await client.call('project.ls', request)
  const path = '.amux/topics/' + directory.topicId
  const historical = { path: '.', overview: 'topic.md', template: false }
  const directoryMaterials = { path, overview: path + '/README.md', template: true }
  expect(detailed.topics.find(topic => topic.zoneId === zoneId)?.materials).toEqual(historical)
  expect(detailed.topics.find(topic => topic.zoneId === directory.zoneId)?.materials).toEqual(directoryMaterials)
  expect(result).toStrictEqual({ ...detailed, topics: detailed.topics.map(({ materials: _materials, ...topic }) => topic) })
  expect(parseRpcNativeResult('project.ls', result, {})).toStrictEqual(result)
  await expect(client.call('project.ls', { materials: false })).resolves.toStrictEqual(result)
  await expect(client.call('project.ls', { materials: 'yes' as never })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(() => parseRpcNativeResult('project.ls', detailed, {})).toThrow()
  const unknown = { ...result, topics: result.topics.map(topic => ({ ...topic, materials: null })) }
  expect(parseRpcNativeResult('project.ls', unknown, request)).toStrictEqual(unknown)
  for (const change of [{ topicId: ' ' }, { directoryPath: null }, { materials: directoryMaterials },
    { materials: { ...historical, path: '..' } }, { materials: { ...historical, overview: 'README.md' } },
    { materials: { ...historical, template: true } }, { materials: { ...historical, owner: 'repo' } }]) {
    const changed = { ...detailed, topics: detailed.topics.map(t => t.zoneId === zoneId ? { ...t, ...change } : t) }
    expect(() => parseRpcNativeResult('project.ls', changed, request)).toThrowError(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  }
  for (const change of [{ ownerSpaceId: 'repo' }, { hostId: 'another' }, { source: 'directory' }, { spaceIds: ['notes'] }]) {
    const malformed = { ...result, topics: result.topics.map(t => t.zoneId === zoneId ? { ...t, ...change } : t) }
    expect(() => parseRpcNativeResult('project.ls', malformed, {})).toThrow()
  }
  const command = await runCompiledObjectCli(['project', 'ls', '--space', 'notes'], objectCliEnvironment(root))
  expect(command.code, command.stderr).toBe(0)
  expect(JSON.parse(command.stdout).result).toEqual({ revision: result.revision,
    projects: result.projects.filter(p => p.spaceId === 'notes'), topics: result.topics.filter(t => t.zoneId === zoneId) })
  await expect(client.call('project.ls', { spaceId: 'absent' })).resolves.toEqual({ revision: result.revision, projects: [], topics: [] })
  expect(await store.read()).toEqual(before)

  const legacy = { ...result, projects: result.projects.map(({ projectId, directoryZoneIds, ownedTopicZoneIds, ...old }) => old) }
  expect(parseRpcNativeResult('project.ls', legacy, {})).toMatchObject({ projects: [
    { ownedTopicZoneIds: [zoneId], directoryZoneIds: [] }, { ownedTopicZoneIds: [directory.zoneId], directoryZoneIds: [] }
  ] })
  const graph = before!.graph
  graph.resources['zone:' + zoneId] = { workspaceId, spaceId, topicId, contentKind: 'topic', ownerSpaceId: folder.spaceId }
  const adopted = await store.commit({ expectedRevision: before!.revision, graph })
  const full = await client.call('project.ls', {})
  expect(full.projects).toMatchObject([
    { spaceId: 'notes', categoryId: 'library', ownedTopicZoneIds: [], topicZoneIds: [zoneId] },
    { spaceId: 'repo', projectId: 'repo', ownedTopicZoneIds: [zoneId, directory.zoneId], directoryZoneIds: ['repo-zone', directory.zoneId] }
  ])
  for (const change of [{ ownedTopicZoneIds: [zoneId] }, { directoryZoneIds: [zoneId] }, { directoryZoneIds: ['repo-zone'] },
    { ownedTopicZoneIds: [directory.zoneId] }, { categoryId: undefined }, { topicZoneIds: [zoneId, zoneId] }]) {
    const malformed = { ...full, projects: full.projects.map(p => p.spaceId === 'notes' ? { ...p, ...change } : p) }
    expect(() => parseRpcNativeResult('project.ls', malformed, {})).toThrowError(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  }
  const display = await client.call('project.ls', { spaceId: 'notes' })
  expect(display).toEqual({ revision: adopted.revision, projects: [full.projects[0]], topics: [full.topics[0]] })
  expect(display.topics[0]).toMatchObject({ topicId, zoneId, ownerSpaceId: 'repo', spaceIds: ['notes', 'repo'] })
  const scoped = await runCompiledObjectCli(['project', 'ls', '--space', 'notes', '--materials'], objectCliEnvironment(root))
  expect(scoped.code, scoped.stderr).toBe(0)
  expect(JSON.parse(scoped.stdout).result).toEqual({ ...display, topics: [{ ...display.topics[0], materials: historical }] })
  expect(await store.read()).toEqual(adopted)
})

it('scopes snapshot to original Topic Zones, retaining independent Space identities and explicit Project filters', async () => {
  const { root, store, client } = await fixture()
  const hostId = 'local', workspaceId = 'shared', directoryPath = join(root, 'research')
  const folder = { spaceId: 'repo', projectId: 'code', name: 'Code', kind: 'folder' as const, hostId, directoryPath }
  const library = { spaceId: 'notes', projectId: null, name: 'Notes', kind: 'container' as const, hostId, directoryPath: join(root, 'notes') }
  const original = { hostId, workspaceId, directoryPath, branch: null }
  const managed = { ...original, zoneId: homeZoneId('content'), kind: 'home' as const }
  const unassigned = { ...managed, zoneId: homeZoneId('unassigned') }
  const legacy = { ...library, kind: 'topic' as const, spaceId: 'legacy', topicId: 'view:legacy' }
  const mote = { ...legacy, kind: 'mote' as const, spaceId: 'mote', topicId: 'view:mote' }
  const topicId = mintObjectId()
  const first = await store.commit({ expectedRevision: 0, graph: {
    spaces: [folder, library, mote, legacy, { ...folder, spaceId: 'other', projectId: 'elsewhere', hostId: 'remote' }],
    zones: [managed, unassigned, { ...original, zoneId: 'root', kind: 'directory' },
      { ...managed, zoneId: homeZoneId(mote.spaceId) }, { ...managed, zoneId: homeZoneId(legacy.spaceId) }],
    bindings: [{ spaceId: folder.spaceId, zoneId: 'root' }, { spaceId: folder.spaceId, zoneId: managed.zoneId },
      { spaceId: library.spaceId, zoneId: managed.zoneId }, { spaceId: legacy.spaceId, zoneId: homeZoneId(legacy.spaceId) },
      { spaceId: mote.spaceId, zoneId: homeZoneId(mote.spaceId) }],
    tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: {
      'space:notes': { ...library, kind: 'topic-category', categoryId: 'library', title: library.name },
      ['zone:' + managed.zoneId]: { workspaceId, spaceId: 'content', topicId, contentKind: 'topic' },
      ['zone:' + unassigned.zoneId]: { workspaceId, spaceId: 'unassigned', topicId: 'view:unassigned', contentKind: 'topic' }
    }
  } })
  const directory = await client.call('space.project-topic.create', {
    spaceId: folder.spaceId, sourceZoneId: 'root', expectedRevision: first.revision, topicId: mintObjectId(), title: 'Index'
  })
  const before = await store.read()
  const include = ['spaces', 'zones'] as Array<'spaces' | 'zones'>
  const query = (id: string, scope: { projectId?: string; workspaceId?: string } = {}) =>
    client.call('app.snapshot', { topicId: id, include, ...scope })
  const result = await query(topicId)
  expect(result).toMatchObject({ spaces: [folder, library], zones: [managed], unavailable: [] })
  expect(await query(topicId, { projectId: folder.projectId })).toMatchObject({ spaces: [folder], zones: [managed] })
  for (const scope of [{ projectId: folder.spaceId }, { projectId: 'elsewhere' }, { workspaceId: 'another' }])
    expect(await query(topicId, scope)).toMatchObject({ spaces: [], zones: [], unavailable: [] })
  expect(await query('view:unassigned')).toMatchObject({ spaces: [], zones: [unassigned] })
  for (const space of [legacy, mote])
    expect(await query(space.topicId)).toMatchObject({ spaces: [space], zones: [{ zoneId: homeZoneId(space.spaceId) }] })
  const command = await runCompiledObjectCli(['app', 'snapshot', '--topic', directory.topicId, '--include', 'spaces,zones'],
    objectCliEnvironment(root))
  expect(command.code, command.stderr).toBe(0)
  expect(JSON.parse(command.stdout).result).toMatchObject({ spaces: [folder], zones: [{ zoneId: directory.zoneId }], unavailable: [] })
  expect(await store.read()).toEqual(before)

  const read = store.read.bind(store)
  const observations = vi.spyOn(store, 'read').mockImplementation(async () => {
    const state = (await read())!
    for (const field of ['tabs', 'regions', 'layouts'])
      Object.defineProperty(state.graph, field, { get() { throw Error('Unexpected workface scan') } })
    return state
  })
  try {
    expect(await query(topicId)).toEqual(result)
    expect(observations).toHaveBeenCalledOnce()
  } finally { observations.mockRestore() }
})

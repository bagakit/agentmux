import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { AgentMuxControlServer, AgentMuxSpatialStateStore, connectAgentMuxRpc } from '@agentmux/core'
import { directoryIdentity, homeZoneId } from '@agentmux/core/space-identity'
import { mintObjectId } from '@agentmux/core/object-id'
import { addProjectTopic, projectTopicZoneId, type AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import { createWorkbenchViewLayout, createWorkspaceLayout } from '@agentmux/core/spatial-layout'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { createHostContent } from '../src/content-owner.js'
import { OrdinaryWorkspaceFiles } from '../src/ordinary-files.js'
import { retainDirectoryIdentity } from '../src/mote-directory-identity.mjs'
import { scratchIdentityContext } from '../src/mote-directories.js'
import { SCRATCH_WORKSPACE_ID, SCRATCH_TOPIC_WIKI_PATH, scratchTopicDirectoryName, scratchTopicStorageRoots } from '../src/mote-topic-model.js'
import { registerKnowledgeTopic, TopicSpatialOwner } from '../src/topic-spatial-owner.js'
import { TopicKnowledgeOwner } from '../src/topic-knowledge.js'
import { ScratchTopics } from '../src/mote-resources.js'

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'projects-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const hostId = 'local', folderId = 'research'
  const scratch = { id: SCRATCH_WORKSPACE_ID, path: join(root, 'scratch'), hostId, name: 'Topics', kind: 'folder' as const }
  const folder = { id: 'repo', path: join(root, 'repo'), hostId, name: 'Research', kind: 'folder' as const }
  const configurationPath = join(root, 'config.json')
  await Promise.all([mkdir(scratch.path), mkdir(folder.path), writeFile(configurationPath, JSON.stringify({
    hosts: [{ id: hostId, kind: 'local', label: 'Local' }], workspaces: [scratch, folder]
  }))])
  const spatial = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const initial = await spatial.commit({ expectedRevision: 0, graph: {
    spaces: [{ spaceId: folderId, kind: 'folder', name: folder.name, hostId, projectId: folderId, directoryPath: folder.path }],
    zones: [{ zoneId: folder.id, kind: 'directory', workspaceId: folder.id, hostId, directoryPath: folder.path, branch: null }],
    bindings: [{ zoneId: folder.id, spaceId: folderId }], tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: {}
  } })
  const topicId = mintObjectId()
  await spatial.commit({ expectedRevision: initial.revision, graph: addProjectTopic(initial.graph, {
    spaceId: folderId, topicId, sourceZoneId: folder.id, title: 'Design', expectedRevision: initial.revision
  }) })
  const change = async (edit: (graph: AgentMuxSpatialGraph) => void) => {
    const { graph, revision } = (await spatial.read())!
    edit(graph)
    await spatial.commit({ expectedRevision: revision, graph })
  }
  const files = new OrdinaryWorkspaceFiles({ helperPath: resolve('apps/host/resources/bin/agentmux-workspace-move') })
  const content = createHostContent({ configurationPath, spatial, files })
  const server = new AgentMuxControlServer({ socketPath: join(root, 'owner.sock'), coreClients: () => [], spatialState: spatial, topics: content.topics!, files: content.files! })
  await server.start()
  onTestFinished(() => server.stop())
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  onTestFinished(() => client.dispose())
  const { category } = await client.call('topic.category.create', { categoryId: mintObjectId(), title: 'Reading' })
  const { topic } = await client.call('topic.create', { topicId: mintObjectId(), categoryId: category.categoryId, title: 'Design' })
  const home = { hostId, zoneId: topic.zoneId, zonePath: topic.directoryPath, workspaceId: scratch.id, workspacePath: scratch.path }
  const directory = { hostId, zoneId: projectTopicZoneId(topicId), zonePath: folder.path, workspaceId: folder.id, workspacePath: folder.path }
  const managed = { spaceId: category.spaceId, topicZoneId: home.zoneId }
  const project = { spaceId: folderId, topicZoneId: directory.zoneId }
  const env = objectCliEnvironment(root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + server.path })
  return { client, env, scratch, category, home, directory, managed, project, change, spatial, files, topicId, topic }
}

async function originalHome(relocated: boolean) {
  const f = await fixture()
  const { hostId, id: workspaceId, path: workspacePath } = f.scratch
  const topicId = 'launcher:original', name = scratchTopicDirectoryName(topicId)
  const original = join(workspacePath, name)
  const zonePath = relocated ? join(scratchTopicStorageRoots(workspacePath).topics, name) : original
  const sourceSpaceId = directoryIdentity(hostId, original), zoneId = homeZoneId(sourceSpaceId)
  const contents = { 'topic.md': '# Research\nOriginal overview\n', [SCRATCH_TOPIC_WIKI_PATH]: '# Original Wiki\n',
    'refs/paper.md': '# Paper\nRetained evidence\n', 'outcome/result.md': '# Result\nPrevious decision\n' }
  for (const path of ['.agents', '.agentmux', 'refs', 'outcome']) await mkdir(join(zonePath, path), { recursive: true })
  for (const [path, content] of Object.entries(contents)) await writeFile(join(zonePath, path), content)
  if (relocated) await retainDirectoryIdentity(zonePath, await scratchIdentityContext(workspacePath, topicId, original))
  const files = async () => (await readdir(zonePath, { recursive: true })).sort()
  const before = await files()
  await f.change(graph => {
    graph.spaces.push({ spaceId: sourceSpaceId, topicId, kind: 'topic', name: 'Research', hostId, directoryPath: original, projectId: null })
    graph.zones.push({ zoneId, workspaceId, kind: 'home', hostId, directoryPath: zonePath, branch: null })
    graph.resources['zone:' + zoneId] = { workspaceId, spaceId: sourceSpaceId, topicId, contentKind: 'topic' }
    graph.bindings.push({ zoneId, spaceId: sourceSpaceId }, { zoneId, spaceId: f.category.spaceId })
    graph.tabs.push({ tabId: 'discussion', zoneId, workspaceId, name: 'Discussion', regionIds: ['thread'] })
    graph.regions.push({ regionId: 'thread', tabId: 'discussion', kind: 'agent', agentSessionId: 'session', runId: 'run',
      execution: { hostId, cwd: zonePath } })
    graph.layouts[workspaceId] = createWorkspaceLayout('original-group', ['discussion'])
    graph.tabLayouts.discussion = createWorkbenchViewLayout('thread')
    graph.resources['tab:discussion'] = { draft: 'Unsent draft', pin: true }
  })
  const checkFiles = async () => {
    expect(await files()).toEqual(before)
    for (const [path, content] of Object.entries(contents)) expect(await readFile(join(zonePath, path), 'utf8')).toBe(content)
    if (relocated) expect(await readdir(workspacePath)).not.toContain(name)
    for (const directory of [f.category.directoryPath, f.directory.zonePath])
      expect(await readdir(directory)).not.toContain('.amux')
  }
  return { ...f, sourceSpaceId, name, topicId, resource: { hostId, workspaceId, workspacePath, zoneId, zonePath }, checkFiles }
}

function storageOwner(f: Awaited<ReturnType<typeof fixture>>) {
  const workspace = () => f.scratch
  const content = new TopicKnowledgeOwner(new ScratchTopics(), f.files, workspace)
  const topics = vi.fn(() => content.listTopicSnapshots()), categories = vi.fn(() => content.listCategories())
  const owner = new TopicSpatialOwner({ state: f.spatial, workspace, topics, categories,
    ensureDefaultCategory: async () => { throw new Error('Ownership retention must not create Projects.') } })
  return { owner, topics, categories }
}

function omitOwner(graph: AgentMuxSpatialGraph, zoneId: string) {
  delete (graph.resources['zone:' + zoneId] as Record<string, unknown>).ownerSpaceId
}

it('records only implicit Home owners in one backed-up revision and skips discovery on restart', async () => {
  const f = await originalHome(true)
  const { spatial, client, category, change, topicId, resource, project, topic } = f
  const { owner, topics, categories } = storageOwner(f)
  const empty = { upgraded: [], pending: [], issues: [] }
  expect(await owner.upgradeImplicitOwners(true)).toEqual(empty)
  expect(topics).not.toHaveBeenCalled()
  await client.call('topic.migrate.apply', { expectedRevision: (await spatial.read())!.revision })
  await change(graph => {
    omitOwner(graph, resource.zoneId)
    omitOwner(graph, topic.zoneId)
    graph.bindings.push({ spaceId: project.spaceId, zoneId: resource.zoneId })
  })
  const before = (await spatial.read())!
  const ids = [topic.topicId, topicId]
  await expect(owner.upgradeImplicitOwners(true, before.revision - 1)).rejects.toMatchObject({ code: 'SPATIAL_STATE_CONFLICT' })
  expect(topics).not.toHaveBeenCalled()
  expect(await owner.upgradeImplicitOwners(false)).toEqual({ ...empty, pending: ids })
  const preview = await client.call('topic.migrate.preview', {})
  expect(preview).toMatchObject({ required: true, unavailable: [], topics: ids.map(id => ({ topicId: id, categorySpaceId: category.spaceId })) })
  expect(await spatial.read()).toEqual(before)
  const receipt = await owner.upgradeImplicitOwners(true, before.revision)
  expect(receipt).toMatchObject({ ...empty, upgraded: ids })
  expect(JSON.parse(await readFile(receipt.backupPath!, 'utf8'))).toEqual(before)
  const expected = structuredClone(before.graph)
  for (const id of [topic.zoneId, resource.zoneId]) Object.assign(expected.resources['zone:' + id]!, { ownerSpaceId: category.spaceId })
  const after = (await new AgentMuxSpatialStateStore(spatial.path).read())!
  expect(after.graph).toEqual(expected)
  expect(after.revision).toBe(before.revision + 1)
  topics.mockClear(); categories.mockClear()
  expect(await owner.upgradeImplicitOwners(true)).toEqual(empty)
  expect(topics).not.toHaveBeenCalled()
  expect(categories).not.toHaveBeenCalled()
  expect(await client.call('topic.migrate.preview', {})).toMatchObject({ required: false, topics: [], unavailable: [] })
  expect(await spatial.read()).toEqual(after)
  await f.checkFiles()
})

it('keeps a missing, mismatched, ambiguous or promoted Home untouched and upgrades independent Topics', async () => {
  const f = await fixture()
  const { client, category, topic, change, spatial } = f
  const { owner } = storageOwner(f)
  const create = async () => (await client.call('topic.create', { topicId: mintObjectId(), categoryId: category.categoryId, title: 'Reading' })).topic
  const missing = await create(), moved = await create(), ambiguous = await create(), promoted = await create()
  const repeated = await create(), explicit = await create()
  const { category: other } = await client.call('topic.category.create', { categoryId: mintObjectId(), title: 'Other' })
  await rm(join(missing.directoryPath, 'topic.md'))
  await writeFile(join(promoted.directoryPath, 'SOUL.md'), '# Personality')
  await change(graph => {
    for (const entry of [topic, missing, moved, ambiguous, promoted, repeated]) omitOwner(graph, entry.zoneId)
    Object.assign(graph.resources['zone:' + explicit.zoneId]!, { topicId: repeated.topicId })
    graph.zones.find(zone => zone.zoneId === moved.zoneId)!.directoryPath = topic.directoryPath
    graph.bindings.push({ spaceId: other.spaceId, zoneId: ambiguous.zoneId })
  })
  const before = (await spatial.read())!
  const result = await owner.upgradeImplicitOwners(true)
  expect(result.upgraded).toEqual([topic.topicId])
  expect(result.issues.map(issue => issue.topicId)).toEqual([missing, moved, ambiguous, promoted, repeated].map(entry => entry.topicId))
  const graph = structuredClone(before.graph)
  Object.assign(graph.resources['zone:' + topic.zoneId]!, { ownerSpaceId: category.spaceId })
  expect((await spatial.read())!.graph).toEqual(graph)
  expect((await owner.upgradeImplicitOwners(true)).upgraded).toEqual([])
  expect((await spatial.read())!.revision).toBe(before.revision + 1)
})

it('rechecks ordinary content and the original revision after the backup', async () => {
  const f = await fixture()
  const { change, spatial, topic } = f
  await change(graph => omitOwner(graph, topic.zoneId))
  const before = (await spatial.read())!
  const { owner, topics, categories } = storageOwner(f)
  const first = await topics(), current = await categories()
  topics.mockResolvedValueOnce(first).mockImplementationOnce(async () => {
    await writeFile(join(topic.directoryPath, 'SOUL.md'), '# Personality')
    return new ScratchTopics().list(f.scratch)
  })
  expect(await owner.upgradeImplicitOwners(true)).toMatchObject({ upgraded: [], issues: [{ topicId: topic.topicId }] })
  expect(await spatial.read()).toEqual(before)
  await rm(join(topic.directoryPath, 'SOUL.md'))
  categories.mockResolvedValueOnce(current).mockImplementationOnce(async () => {
    await change(graph => { graph.resources['other'] = { draft: 'New edit' } })
    return current
  })
  await expect(owner.upgradeImplicitOwners(true, before.revision)).rejects.toMatchObject({ code: 'SPATIAL_STATE_CONFLICT' })
  expect((await spatial.read())!.graph).toEqual({ ...before.graph, resources: { ...before.graph.resources, other: { draft: 'New edit' } } })
})

it('retains a classified Home through public migration and refuses stale category observations', async () => {
  const f = await fixture()
  const { client, change, spatial, category, topic } = f
  await change(graph => omitOwner(graph, topic.zoneId))
  const before = (await spatial.read())!
  const { owner, topics, categories } = storageOwner(f)
  const unknown = await topics()
  delete unknown.find(entry => entry.id === topic.topicId)!.kind
  topics.mockResolvedValueOnce(unknown)
  expect(await owner.upgradeImplicitOwners(true)).toMatchObject({ upgraded: [], issues: [{ topicId: topic.topicId }] })
  categories.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...category, categoryId: mintObjectId() }])
  for (const execute of [false, true]) expect(await owner.upgradeImplicitOwners(execute)).toMatchObject({
    pending: [], upgraded: [], issues: [{ topicId: topic.topicId }]
  })
  expect(await spatial.read()).toEqual(before)
  const preview = await client.call('topic.migrate.preview', {})
  expect(preview.topics).toMatchObject([{ topicId: topic.topicId, zoneId: topic.zoneId, categorySpaceId: category.spaceId }])
  const receipt = await client.call('topic.migrate.apply', { expectedRevision: preview.spatialRevision })
  expect(receipt.migratedTopicIds).toEqual([topic.topicId])
  expect(JSON.parse(await readFile(receipt.backupPath!, 'utf8'))).toEqual(before)
  const graph = structuredClone(before.graph)
  Object.assign(graph.resources['zone:' + topic.zoneId]!, { ownerSpaceId: category.spaceId })
  expect((await spatial.read())!.graph).toEqual(graph)
})

it.each([false, true])('keeps the same legacy Topic materials and workface through Project conversion (relocated=%s)', async relocated => {
  const { client, spatial, category, project, name, topicId, sourceSpaceId, resource, checkFiles } = await originalHome(relocated)
  const { zoneId, hostId, workspaceId, workspacePath, zonePath } = resource
  const { spaceId } = category
  const before = (await spatial.read())!
  const preview = await client.call('topic.migrate.preview', {})
  expect(preview).toMatchObject({ spatialRevision: before.revision, required: true, unavailable: [],
    topics: [{ topicId, sourceSpaceId, zoneId, categorySpaceId: spaceId }] })
  expect(await spatial.read()).toEqual(before)
  const receipt = await client.call('topic.migrate.apply', { expectedRevision: preview.spatialRevision })
  expect(receipt).toMatchObject({ migratedTopicIds: [topicId], diskDurability: 'confirmed' })
  expect(JSON.parse(await readFile(receipt.backupPath!, 'utf8'))).toEqual(before)
  const graph = (await new AgentMuxSpatialStateStore(spatial.path).read())!.graph
  expect(graph.spaces.some(space => space.spaceId === sourceSpaceId)).toBe(false)
  expect(graph.bindings.filter(binding => binding.zoneId === zoneId)).toEqual([{ spaceId, zoneId }])
  for (const key of ['tabs', 'regions', 'layouts', 'tabLayouts', 'zones'] as const) expect(graph[key]).toEqual(before.graph[key])
  expect(graph.resources['tab:discussion']).toEqual(before.graph.resources['tab:discussion'])
  expect(await client.call('topic.migrate.apply', { expectedRevision: receipt.spatialRevision }))
    .toMatchObject({ spatialRevision: receipt.spatialRevision, migratedTopicIds: [], backupPath: null })

  const result = await client.call('project.ls', { spaceId, materials: true })
  const topic = result.topics.find(item => item.topicId === topicId)!
  expect(topic).toMatchObject({ zoneId, workspaceId, hostId, ownerSpaceId: spaceId, directoryPath: zonePath,
    materials: { path: '.', overview: 'topic.md', template: false } })
  const path = topic.materials!.overview
  const read = await client.call('file.read', { spaceId, zoneId, path, expectedResource: { hostId, workspaceId, workspacePath } })
  expect(read.resource).toEqual({ ...resource, path: name + '/topic.md', ...(relocated ? { logicalDirectory: name } : {}) })
  expect(read.result).toMatchObject({ status: 'read', document: { content: expect.stringContaining('Original overview') } })
  const source = { resource, path: topic.materials!.path, kind: 'directory' as const }
  const add = { source, expectedRevision: 0, action: 'add' as const }
  expect((await client.call('topic.knowledge.project', { spaceId })).sources).toEqual([])
  await expect(client.call('topic.knowledge.source', { ...add, spaceId: project.spaceId })).rejects.toThrow()
  expect(await client.call('topic.knowledge.source', { ...add, spaceId })).toMatchObject({ sources: [source], revision: 1 })
  expect(await client.call('topic.knowledge.project', { spaceId, query: 'Original overview' }))
    .toMatchObject({ documents: [{ sourceIndex: 0, path }], unavailable: [] })
  expect(await client.call('topic.knowledge.project', { spaceId, query: 'Retained evidence' }))
    .toMatchObject({ documents: [{ sourceIndex: 0, path: 'refs/paper.md' }], unavailable: [] })
  expect(await client.call('topic.knowledge.source', { spaceId, source, action: 'remove', expectedRevision: 1 }))
    .toMatchObject({ sources: [], revision: 2 })
  expect((await client.call('topic.knowledge.project', { spaceId, query: '' })).documents).toEqual([])
  expect(await client.call('topic.migrate.preview', {})).toMatchObject({ required: false, topics: [], unavailable: [] })
  await checkFiles()
})

it('lists both kinds of materials on the original directory Project through the compiled CLI', async () => {
  const { client, env, category, project, topicId, resource, change, checkFiles } = await originalHome(true)
  const { zoneId } = resource
  const { spaceId } = project
  await change(graph => {
    const key = 'zone:' + zoneId
    graph.resources[key] = { ...graph.resources[key] as object, ownerSpaceId: spaceId }
    graph.bindings.push({ zoneId, spaceId })
  })
  const preview = await client.call('topic.migrate.preview', {})
  expect(preview).toMatchObject({ topics: [{ topicId, zoneId, categorySpaceId: spaceId }], unavailable: [] })
  const applied = await runCompiledObjectCli(['topic', 'migrate', 'apply', '--revision', String(preview.spatialRevision)], env)
  expect(applied.code, applied.stderr).toBe(0)
  expect(JSON.parse(applied.stdout).result.migratedTopicIds).toEqual([topicId])
  const listed = await runCompiledObjectCli(['project', 'ls', '--space', spaceId, '--materials'], env)
  expect(listed.code, listed.stderr).toBe(0)
  const catalog = await client.call('project.ls', { spaceId, materials: true })
  expect(JSON.parse(listed.stdout).result).toEqual(catalog)
  expect(catalog.topics).toContainEqual(expect.objectContaining({ zoneId, topicId, ownerSpaceId: spaceId,
    spaceIds: expect.arrayContaining([category.spaceId, spaceId]), materials: { path: '.', overview: 'topic.md', template: false } }))
  expect(catalog.topics).toContainEqual(expect.objectContaining({ zoneId: project.topicZoneId, source: 'directory',
    materials: expect.objectContaining({ template: true }) }))
  await checkFiles()
})

it('searches and edits the original managed Markdown through Files, retaining stale sources for removal', async () => {
  const { client, category, home, managed, project, change } = await fixture()
  const { spaceId } = managed
  const source = { resource: home, path: 'papers', kind: 'directory' as const }
  const add = { spaceId, source, action: 'add' as const, expectedRevision: 0 }
  const path = 'papers/results.md'
  expect(home.zonePath).not.toBe(category.directoryPath)
  expect(home.zonePath.startsWith(home.workspacePath + '/')).toBe(false)
  await mkdir(join(home.zonePath, source.path))
  await writeFile(join(home.zonePath, path), '# Results\nPreserved hypothesis')
  await expect(client.call('topic.knowledge.source', { ...add, spaceId: project.spaceId })).rejects.toThrow()
  await expect(client.call('topic.knowledge.source', { ...add, source: {
    ...source, resource: { ...home, zonePath: category.directoryPath }
  } })).rejects.toThrow()
  expect(await client.call('topic.knowledge.source', add)).toMatchObject({ sources: [source], diskDurability: 'confirmed', revision: 1 })
  const read = await client.call('topic.knowledge.project', { spaceId, query: 'hypothesis' })
  expect(read).toMatchObject({ documents: [{ path, sourceIndex: 0, snippet: expect.stringContaining('hypothesis') }], unavailable: [] })
  const params = { spaceId, zoneId: home.zoneId, path, expectedResource: {
    workspaceId: home.workspaceId, workspacePath: home.workspacePath, hostId: home.hostId
  } }
  const original = await client.call('file.read', params)
  expect(original.resource).toMatchObject({ ...home, logicalDirectory: expect.any(String) })
  if (!original.resource || original.result.status !== 'read') throw new Error('Missing original document.')
  const edit = { ...params, expectedResource: original.resource, expectedRevision: original.result.document.revision, content: '# Results\nVerified' }
  expect((await client.call('file.write', edit)).result.status).toBe('written')
  expect((await client.call('file.write', { ...edit, content: 'stale' })).result.status).toBe('conflict')
  await change(graph => { graph.bindings = graph.bindings.filter(b => b.zoneId !== home.zoneId) })
  expect(await client.call('topic.knowledge.project', { spaceId, query: 'Verified' })).toMatchObject({
    sources: [source], documents: [], unavailable: [expect.any(String)]
  })
  expect(await client.call('topic.knowledge.source', { ...add, expectedRevision: 1, action: 'remove' })).toMatchObject({ sources: [] })
  expect(await readFile(join(home.zonePath, path), 'utf8')).toBe(edit.content)
})

it('links either kind of Topic to a different Project without promoting a display binding to ownership', async () => {
  const { client, directory, managed, project, home, change } = await fixture()
  const path = 'design.md'
  await writeFile(join(directory.zonePath, path), '# Experiment\nDirectory')
  await writeFile(join(home.zonePath, path), '# Evidence\nManaged')
  const outbound = { ...managed, action: 'add' as const, expectedRevision: 0, link: {
    kind: 'section' as const, targetSpaceId: project.spaceId, target: directory, path, heading: 'Experiment'
  } }
  const section = { kind: 'section' as const, target: home, targetSpaceId: managed.spaceId, path, heading: 'Evidence' }
  const workface = { kind: 'workface' as const, target: home, targetSpaceId: managed.spaceId, share: 'workface' as const }
  const add = { ...project, action: 'add' as const, expectedRevision: 0, link: section }
  await expect(client.call('topic.project.link', { ...add, link: { ...section, targetSpaceId: project.spaceId } })).rejects.toThrow()
  await expect(client.call('topic.project.link', { ...add, link: { ...section, heading: 'Experiment' } })).rejects.toThrow()
  expect(await client.call('topic.project.link', outbound)).toMatchObject({ links: [outbound.link], revision: 1 })
  expect(await client.call('topic.project.link', add)).toMatchObject({ links: [section], revision: 1 })
  await change(graph => {
    graph.bindings.push({ spaceId: project.spaceId, zoneId: home.zoneId })
    graph.bindings.push({ spaceId: managed.spaceId, zoneId: directory.zoneId })
    graph.tabs.push({ tabId: 'research-tab', zoneId: home.zoneId, workspaceId: home.workspaceId, name: 'Topic', regionIds: ['agent'] })
    graph.regions.push({ regionId: 'agent', tabId: 'research-tab', kind: 'agent', agentSessionId: 'session', runId: 'run',
      execution: { hostId: home.hostId, cwd: home.zonePath } })
    graph.layouts[home.workspaceId] = createWorkspaceLayout('group', ['research-tab'])
    graph.tabLayouts['research-tab'] = createWorkbenchViewLayout('agent')
  })
  for (const scope of [{ ...project, spaceId: managed.spaceId }, { ...managed, spaceId: project.spaceId }])
    await expect(client.call('topic.project.links', scope)).rejects.toThrow()
  const session = { kind: 'session' as const, targetSpaceId: managed.spaceId, share: 'session' as const, target: {
    hostId: home.hostId, zoneId: home.zoneId, tabId: 'research-tab', regionId: 'agent', agentSessionId: 'session', runId: 'run',
    displayWorkspaceId: home.workspaceId, groupId: 'group'
  } }
  await expect(client.call('topic.project.link', { ...add, expectedRevision: 1, link: {
    ...session, target: { ...session.target, runId: 'stale' }
  } })).rejects.toThrow()
  expect(await client.call('topic.project.link', { ...add, expectedRevision: 1, link: session })).toMatchObject({ links: [section, session] })
  await rm(home.zonePath, { recursive: true })
  expect(await client.call('topic.project.link', { ...add, expectedRevision: 2, link: workface })).toMatchObject({
    diskDurability: 'confirmed', links: [section, session, workface]
  })
  expect(await client.call('topic.project.link', { ...add, action: 'remove', expectedRevision: 3, link: section }))
    .toMatchObject({ links: [session, workface] })
  expect((await client.call('topic.project.links', managed)).links).toEqual([outbound.link])
})

it('checks the bound home before preview and only initializes an empty original directory', async () => {
  const { client, scratch, category, home, managed, change, spatial } = await fixture()
  const { spaceId } = managed
  const existing = await client.call('topic.knowledge.template', { action: 'preview', spaceId, resource: home })
  expect(existing.issue).toMatch(/empty directory/iu)
  const id = mintObjectId(), directoryPath = scratchTopicDirectoryName(id)
  const zonePath = join(scratch.path, directoryPath)
  await mkdir(zonePath)
  await change(graph => registerKnowledgeTopic(graph, scratch, {
    id, directoryPath, title: 'Empty', kind: 'topic', topicPath: 'topic.md', collaborators: [], summary: ''
  }, category))
  const zoneId = (await spatial.read())!.graph.zones.find(value => value.directoryPath === zonePath)!.zoneId
  const resource = { ...home, zoneId, zonePath }
  const preview = await client.call('topic.knowledge.template', { action: 'preview', spaceId, resource })
  expect(preview.issue).toBeUndefined()
  const request = { spaceId, resource, action: 'apply' as const, expectedPreview: preview.preview!, operationId: 'initialize-topic' }
  const wrong = await client.call('topic.knowledge.template', { ...request, resource: { ...resource, zonePath: category.directoryPath } })
  expect(wrong.issue).toMatch(/binding/iu)
  expect(await readdir(zonePath)).toEqual([])
  const applied = await client.call('topic.knowledge.template', request)
  expect(applied.issue).toBeUndefined()
  expect(applied.items.map(item => item.status)).toEqual(['created', 'created', 'created'])
  expect((await readdir(zonePath)).sort()).toEqual(['README.md', 'outcome', 'refs'])
  expect(await readdir(category.directoryPath)).not.toContain('README.md')
  const source = { resource, path: 'README.md', kind: 'markdown' as const }
  expect(await client.call('topic.knowledge.source', { spaceId, action: 'add', source, expectedRevision: 0 }))
    .toMatchObject({ sources: [source], diskDurability: 'confirmed' })
  expect(await client.call('topic.knowledge.project', { spaceId, query: 'sources' }))
    .toMatchObject({ documents: [{ path: 'README.md' }], unavailable: [] })
})

it('gives no Topic access to a Mote home even with a real readable directory and a surviving binding', async () => {
  const { client, managed, home, change } = await fixture()
  const original = await readFile(join(home.zonePath, 'topic.md'), 'utf8')
  await change(graph => {
    const key = 'zone:' + home.zoneId
    graph.resources[key] = { ...graph.resources[key] as object, contentKind: 'mote' }
  })
  const { spaceId } = managed
  const catalog = await client.call('project.ls', { spaceId, materials: true })
  expect(catalog.topics.some(topic => topic.zoneId === home.zoneId)).toBe(false)
  await expect(client.call('topic.project.links', managed)).rejects.toThrow()
  for (const source of [{ resource: home, path: 'topic.md', kind: 'markdown' }, { resource: home, path: '.', kind: 'directory' }] as const)
    await expect(client.call('topic.knowledge.source', { spaceId, action: 'add', source, expectedRevision: 0 })).rejects.toThrow()
  expect((await client.call('topic.knowledge.template', { spaceId, resource: home, action: 'preview' })).issue).toMatch(/binding/iu)
  expect((await client.call('topic.knowledge.project', { spaceId })).sources).toEqual([])
  expect(await readFile(join(home.zonePath, 'topic.md'), 'utf8')).toBe(original)
})

it.each([false, true])('keeps both file memberships and restricts link changes to a confirmed owner (legacy %s)', async legacy => {
  const { client, managed, home, change, project, directory } = await fixture()
  const { category } = await client.call('topic.category.create', { categoryId: mintObjectId(), title: 'Additional' })
  await change(graph => {
    if (legacy) delete (graph.resources['zone:' + home.zoneId] as Record<string, unknown>).ownerSpaceId
    graph.bindings.push({ zoneId: home.zoneId, spaceId: category.spaceId })
  })
  const source = { resource: home, path: 'topic.md', kind: 'markdown' as const }
  const link = { kind: 'workface' as const, targetSpaceId: project.spaceId, target: directory }
  for (const spaceId of [category.spaceId, managed.spaceId]) {
    const add = client.call('topic.project.link', { spaceId, topicZoneId: home.zoneId, action: 'add', expectedRevision: 0, link })
    if (legacy || spaceId !== managed.spaceId) await expect(add).rejects.toMatchObject({ code: 'PROJECT_LINK_CHANGED' })
    else expect(await add).toMatchObject({ links: [link], diskDurability: 'confirmed' })
    expect(await client.call('topic.knowledge.source', { spaceId, source, action: 'add', expectedRevision: 0 }))
      .toMatchObject({ sources: [source], diskDurability: 'confirmed' })
  }
})

it('rechecks membership when a managed file leaves the Project during section confirmation', async () => {
  const { client, project, managed, home, change, files } = await fixture()
  const path = 'evidence.md'
  await writeFile(join(home.zonePath, path), '# Evidence')
  const read = files.read.bind(files)
  vi.spyOn(files, 'read').mockImplementationOnce(async (...args) => {
    const result = await read(...args)
    await change(graph => { graph.bindings = graph.bindings.filter(value => value.zoneId !== home.zoneId) })
    return result
  })
  const link = { kind: 'section' as const, targetSpaceId: managed.spaceId, target: home, path, heading: 'Evidence' }
  await expect(client.call('topic.project.link', { ...project, link, action: 'add', expectedRevision: 0 }))
    .rejects.toMatchObject({ code: 'PROJECT_LINK_CHANGED' })
  expect(files.read).toHaveBeenCalledOnce()
  expect(await client.call('topic.project.links', project)).toMatchObject({ revision: 0, links: [] })
  expect(await readFile(join(home.zonePath, path), 'utf8')).toBe('# Evidence')
})

it.each(['managed', 'directory'] as const)('keeps a %s Topic section readable and removable in its new Project', async kind => {
  const { client, managed, project, home, directory, topicId, topic, files, spatial } = await fixture()
  const { category } = await client.call('topic.category.create', { categoryId: mintObjectId(), title: 'Destination' })
  const scope = kind === 'managed' ? managed : project
  const target = kind === 'managed' ? home : directory
  const destination = { ...scope, spaceId: category.spaceId }
  const path = 'decisions.md', heading = 'Decision'
  const original = '# Decision\nOriginal evidence'
  await writeFile(join(target.zonePath, path), original)
  const link = { kind: 'section' as const, path, heading, target, ...(kind === 'managed' ? { targetSpaceId: scope.spaceId } : {}) }
  const added = await client.call('topic.project.link', { ...scope, action: 'add', link, expectedRevision: 0 })
  const expectedRevision = (await spatial.read())!.revision
  if (kind === 'managed') await client.call('topic.move', { topicId: topic.topicId, categoryId: category.categoryId, expectedRevision })
  else await client.call('space.project-topic.transfer', { spaceId: scope.spaceId, topicId,
    targetSpaceId: category.spaceId, confirmation: 'transfer', expectedRevision })
  const transferred = await spatial.read()
  const read = vi.spyOn(files, 'read')
  await expect(client.call('topic.project.links', scope)).rejects.toMatchObject({ code: 'PROJECT_LINK_CHANGED' })
  const listing = await client.call('topic.project.links', destination)
  expect(read).not.toHaveBeenCalled()
  expect(await spatial.read()).toEqual(transferred)
  expect(listing).toEqual({ ...destination, revision: added.revision, links: [{ ...link, targetSpaceId: destination.spaceId }] })
  const section = listing.links[0]!
  if (section.kind !== 'section') throw new Error('Expected the original Markdown section.')
  const { hostId, workspaceId, workspacePath, zoneId } = section.target
  const request = { zoneId, path: section.path, expectedResource: { hostId, workspaceId, workspacePath } }
  await expect(client.call('file.read', { ...request, spaceId: scope.spaceId })).rejects.toMatchObject({ code: 'FILE_RESOURCE_MISMATCH' })
  expect(await client.call('file.read', { ...request, spaceId: section.targetSpaceId! })).toMatchObject({
    resource: target, result: { status: 'read', document: { content: original } }
  })
  const remove = { ...destination, action: 'remove' as const, link: section, expectedRevision: listing.revision }
  await expect(client.call('topic.project.link', { ...remove, spaceId: scope.spaceId })).rejects.toMatchObject({ code: 'PROJECT_LINK_CHANGED' })
  await expect(client.call('topic.project.link', { ...remove, expectedRevision: 0 })).rejects.toMatchObject({ code: 'PROJECT_LINK_CHANGED' })
  expect(await client.call('topic.project.links', destination)).toEqual(listing)
  expect(await client.call('topic.project.link', remove)).toMatchObject({ links: [], revision: listing.revision + 1 })
  expect((await client.call('topic.project.links', destination)).links).toEqual([])
  expect(await readFile(join(target.zonePath, path), 'utf8')).toBe(original)
})

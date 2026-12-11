import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { AgentMuxControlServer, AgentMuxSpatialStateStore, connectAgentMuxRpc } from '@agentmux/core'
import { mintObjectId } from '@agentmux/core/object-id'
import { addProjectTopic, projectTopicZoneId, type AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import { createWorkbenchViewLayout, createWorkspaceLayout } from '@agentmux/core/spatial-layout'
import { createHostContent } from '../src/content-owner.js'
import { OrdinaryWorkspaceFiles } from '../src/ordinary-files.js'
import { SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName } from '../src/mote-topic-model.js'
import { registerKnowledgeTopic } from '../src/topic-spatial-owner.js'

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
  return { client, scratch, category, home, directory, managed, project, change, spatial, files, topicId, topic }
}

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
  await expect(client.call('topic.project.links', managed)).rejects.toThrow()
  const source = { resource: home, path: 'topic.md', kind: 'markdown' as const }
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

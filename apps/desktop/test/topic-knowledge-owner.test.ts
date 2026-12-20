import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, AgentMuxRpcService } from '@agentmux/core'
import { connectAgentMuxRpc, type ExecutionHost } from '@agentmux/core'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { mintObjectId } from '@agentmux/core/object-id'
import { addProjectTopic, projectCatalog, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { desktopBindingsFromSpatial, desktopSpatialGraph, DesktopSpatialPersistence } from '../src/renderer/src/lib/desktop-spatial-state'
import { SCRATCH_DIRECTORY_IDENTITY_PATH, ScratchTopics } from '@agentmux/host/mote-resources'
import { WorkspaceFiles } from '../src/main/workspace-files'
import { TopicKnowledgeOwner } from '@agentmux/host/topic-knowledge'
import { TopicSpatialOwner } from '@agentmux/host/topic-spatial-owner'
import { createWorkspaceLayout } from '@agentmux/layout'
import { FileReadOwner } from '@agentmux/host/file-read-owner'
import { topicContentSpaceId, topicContentZoneId, UNCLASSIFIED_TOPIC_CATEGORY_ID } from '@agentmux/host/topic-categories'
import { MOTE_SOUL_PATH, SCRATCH_WORKSPACE_ID, scratchTopicPhysicalPath, scratchTopicStorageRoots } from '@agentmux/host/mote-model'
import type { AppConfig, WorkspaceRecord } from '../src/shared/contracts'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc'

vi.mock('electron', () => ({ nativeImage: { createFromBuffer: () => { throw new Error('Avatar decoding is outside this content-only test.') } } }))

const roots: string[] = [], servers: AgentMuxControlServer[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})
const CATEGORY = '11111111-1111-4111-8111-111111111111'
async function fixture(sharedState?: AgentMuxSpatialStateStore) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-topic-owner-'))); roots.push(root)
  const path = join(root, 'scratch'); await mkdir(path)
  const workspace: WorkspaceRecord = { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', path, kind: 'folder' }
  const scratch = new ScratchTopics(), files = new WorkspaceFiles(() => ({ kind: 'local' } as ExecutionHost))
  const state = sharedState ?? new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const owner = new TopicKnowledgeOwner(scratch, files, () => workspace)
  const spatial = new TopicSpatialOwner({ state, workspace: () => workspace, topics: () => owner.listTopicSnapshots(),
    categories: () => owner.listCategories(), ensureDefaultCategory: () => owner.ensureDefaultCategoryContent() })
  owner.setSpatialPort(spatial)
  return { root, workspace, scratch, files, state, owner, spatial }
}

async function projectFixture() {
  const f = await fixture(), socketPath = join(f.root, 'topics.sock')
  const hosts = ['local', 'other'], directoryPath = join(f.root, 'research')
  await mkdir(directoryPath)
  const spaces = hosts.map(hostId => ({ spaceId: hostId, hostId, kind: 'folder' as const, projectId: hostId, name: 'Research', directoryPath }))
  const zones = hosts.map(hostId => ({ zoneId: 'root-' + hostId, workspaceId: 'repo-' + hostId, kind: 'directory' as const, hostId, directoryPath, branch: null }))
  const bindings = hosts.map(spaceId => ({ spaceId, zoneId: 'root-' + spaceId }))
  await f.state.commit({ expectedRevision: 0, graph: { spaces, zones, bindings, resources: {}, tabs: [], regions: [], layouts: {}, tabLayouts: {} } })
  const server = new AgentMuxControlServer({ socketPath, spatialState: f.state, coreClients: () => [], topics: f.owner })
  servers.push(server); await server.start()
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
  const createDirectory = async (topicId: string, spaceId = 'local') => client.call('space.project-topic.create', {
    topicId, spaceId, sourceZoneId: 'root-' + spaceId, title: 'Index', expectedRevision: (await f.state.read())!.revision
  })
  return { ...f, client, createDirectory, env: objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + socketPath }) }
}

async function registerMote(f: Awaited<ReturnType<typeof fixture>>, topicId: string, identity: 'Home' | 'Space' | 'both' = 'both') {
  const mote = await f.scratch.ensureMote(f.workspace, topicId)
  const zoneId = topicContentZoneId(f.workspace, mote), spaceId = topicContentSpaceId(f.workspace, mote)
  const directoryPath = scratchTopicPhysicalPath(f.workspace, mote)
  const { graph, revision } = (await f.state.read())!
  if (identity !== 'Home') {
    graph.spaces.push({ spaceId, kind: 'mote', topicId, name: 'Private', hostId: 'local', directoryPath, projectId: null })
    graph.bindings.push({ zoneId, spaceId })
  }
  graph.zones.push({ zoneId, workspaceId: f.workspace.id, kind: 'home', hostId: 'local', directoryPath, branch: null })
  graph.bindings.push({ zoneId, spaceId: 'local' })
  graph.resources['zone:' + zoneId] = { spaceId, ...(identity === 'Space' ? {} : { topicId }), contentKind: 'mote', workspaceId: f.workspace.id }
  const state = await f.state.commit({ expectedRevision: revision, graph })
  return { topicId, zoneId, directoryPath, state }
}

async function desktopProjectFixture() {
  const f = await fixture(), topicId = mintObjectId()
  const repo: WorkspaceRecord = { id: 'source', hostId: 'local', name: 'Code', kind: 'folder', path: join(f.root, 'repo') }
  await mkdir(repo.path)
  const config: AppConfig = { version: 9, executors: {}, hosts: [{ id: 'local', kind: 'local', label: 'Local' }],
    workspaces: [f.workspace, repo], appearance: { terminalTheme: 'graphite' }, browser: { toolbar: {
      selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
  const base = { config, sessions: [], tabs: {}, layouts: {}, spaceZoneBindings: {}, spatialRequests: {}, projectGroups: [] }
  const initial = desktopSpatialGraph(base, []), project = projectCatalog(initial).projects[0]!
  const directory = addProjectTopic(initial, { spaceId: project.spaceId, sourceZoneId: project.zoneIds[0]!, topicId, title: 'Index', expectedRevision: 1 })
  const content = await f.scratch.ensure(f.workspace, topicId, 'Retained notes')
  const directoryPath = scratchTopicPhysicalPath(f.workspace, content)
  const file = join(directoryPath, 'topic.md')
  await writeFile(file, '# Readable draft\n')
  const other = await f.scratch.ensure(f.workspace, mintObjectId(), 'Independent')
  const zoneId = topicContentZoneId(f.workspace, content), spaceId = topicContentSpaceId(f.workspace, content)
  return { f, topicId, base, config, initial, directory, content, directoryPath, file, other, zoneId, spaceId }
}

describe('Topic knowledge content owner uses original files and Core membership', () => {
  it('creates in a directory Project and moves to a displayed Project without replacing any other occurrence', async () => {
    const f = await projectFixture(), topicId = mintObjectId(), entryId = mintObjectId()
    try {
      const created = await runCompiledObjectCli(['topic', 'create', '--space', 'local', '--topic', topicId, '--title', 'Notes'], f.env)
      expect(created.code, created.stderr).toBe(0)
      const { topic } = JSON.parse(created.stdout).result
      expect(topic).toMatchObject({ topicId, ownerSpaceId: 'local', projectSpaceIds: ['local'], categorySpaceIds: [] })
      const { zoneId, directoryPath } = topic
      expect((await f.client.call('topic.category.ls', {})).categories).toEqual([])
      const preview = await f.client.call('topic.migrate.preview', {})
      expect(preview).toMatchObject({ topics: [], required: false, unavailable: [] })
      expect(await f.client.call('topic.migrate.apply', { expectedRevision: preview.spatialRevision }))
        .toMatchObject({ migratedTopicIds: [], spatialRevision: preview.spatialRevision, backupPath: null })
      const { entry } = await f.client.call('topic.knowledge.write', { topicId, entryId, title: 'Research', content: 'Evidence',
        form: 'derived', certainty: 'proposal', scope: 'Ranking', sources: [{ kind: 'topic', topicId }], expectedRevision: null })
      const search = (categorySpaceId: string) => f.client.call('topic.knowledge.search', { query: 'Evidence', categorySpaceId })
      const legacy = await search('local')
      expect(legacy.entries).toEqual([entry])
      expect(legacy.observation.record.spaceId).toBe('local')
      const direct = await f.client.call('topic.knowledge.search', { query: 'Evidence', spaceId: 'local', includeEntryResources: true })
      expect(direct.entries).toEqual([entry])
      expect(direct.entryResources).toEqual([{ topicId, resource: expect.objectContaining({ zoneId, zonePath: directoryPath }) }])
      expect(direct.observation.record).toMatchObject({ spaceId: 'local', counters: { topicsVisited: 1 } })
      const outside = await f.client.call('topic.knowledge.search', { query: 'Evidence', spaceId: 'other' })
      expect(outside).toMatchObject({ entries: [], documents: [], unavailable: [],
        observation: { record: { spaceId: 'other', counters: { topicsVisited: 0, candidates: 0, readBytes: 0 } } } })
      const { category } = await f.client.call('topic.category.create', { categoryId: CATEGORY, title: 'Reading' })
      for (const spaceId of ['other', category.spaceId]) await f.state.bind({ kind: 'zone-space', spaceId, zoneId }, false)
      const current = (await f.state.read())!, graph = current.graph
      graph.tabs.push({ tabId: 'chat', zoneId, workspaceId: f.workspace.id, name: null, regionIds: ['thread'] })
      graph.regions.push({ regionId: 'thread', tabId: 'chat', kind: 'agent', agentSessionId: 'session', runId: 'run',
        execution: { hostId: f.workspace.hostId, cwd: directoryPath } })
      graph.resources['tab:chat'] = { draft: 'Keep draft' }
      const before = await f.state.commit({ expectedRevision: current.revision, graph })
      const original = (await f.client.call('topic.inspect', { topicId })).topic!
      expect(original).toMatchObject({ zoneId, ownerSpaceId: 'local', categorySpaceIds: [category.spaceId],
        projectSpaceIds: ['local', 'other', category.spaceId], chatIds: ['chat'] })
      await expect(f.client.call('topic.move', { topicId, targetSpaceId: 'other', expectedRevision: before.revision }))
        .rejects.toMatchObject({ code: 'PROJECT_TOPIC_TARGET_CHANGED' })
      await expect(f.client.call('topic.move', { topicId, targetSpaceId: category.spaceId, expectedRevision: current.revision }))
        .rejects.toMatchObject({ code: 'SPATIAL_STATE_CONFLICT' })
      expect(await f.state.read()).toEqual(before)
      const moved = await runCompiledObjectCli(['topic', 'move', '--topic', topicId, '--to-space', category.spaceId,
        '--revision', String(before.revision)], f.env)
      expect(moved.code, moved.stderr).toBe(0)
      const receipt = JSON.parse(moved.stdout).result
      expect(receipt).toMatchObject({ previousCategorySpaceIds: [category.spaceId], topic: { topicId, zoneId, directoryPath,
        ownerSpaceId: category.spaceId, projectSpaceIds: ['other', category.spaceId], categorySpaceIds: [category.spaceId] } })
      expect((await search('local')).entries).toEqual([])
      expect((await search(category.spaceId)).entries).toEqual([entry])
      const retry = await f.client.call('topic.create', { topicId, title: 'Ignored', spaceId: 'local' })
      expect(retry.topic).toEqual(receipt.topic)
      const back = await f.client.call('topic.move', { topicId, targetSpaceId: 'local', expectedRevision: receipt.spatialRevision })
      expect(back).toMatchObject({ previousCategorySpaceIds: [category.spaceId], topic: { topicId, zoneId,
        ownerSpaceId: 'local', projectSpaceIds: ['other', 'local'], categorySpaceIds: [], directoryPath, chatIds: ['chat'] } })
      const reopened = (await new AgentMuxSpatialStateStore(f.state.path).read())!.graph
      expect(projectCatalog(reopened).topics).toMatchObject([{ topicId, zoneId, ownerSpaceId: 'local', spaceIds: ['other', 'local'] }])
      expect(reopened.tabs).toEqual(before.graph.tabs)
      expect(reopened.regions).toEqual(before.graph.regions)
      expect(reopened.resources['tab:chat']).toEqual(before.graph.resources['tab:chat'])
      expect((await f.client.call('topic.knowledge.read', { topicId, entryId })).entry).toEqual(entry)
      expect((await f.client.call('topic.ls', {})).topics).toEqual([back.topic])
    } finally { await f.client.dispose() }
  })

  it('keeps a promoted directory Topic searchable without including an unrelated displayed Mote', async () => {
    const f = await projectFixture(), topicId = mintObjectId(), entryId = mintObjectId()
    try {
      const { topic } = await f.client.call('topic.create', { spaceId: 'local', topicId, title: 'Retained' })
      const { entry } = await f.client.call('topic.knowledge.write', { topicId, entryId, title: 'Research', content: 'Evidence',
        form: 'derived', certainty: 'proposal', scope: 'Ranking', sources: [{ kind: 'topic', topicId }], expectedRevision: null })
      const { promotion } = await f.client.call('topic.promote.apply', { topicId, operationId: mintObjectId() })
      expect(promotion).toMatchObject({ state: 'complete', topic: { topicId, zoneId: topic.zoneId, contentKind: 'mote',
        projectSpaceIds: ['local'], ownerSpaceId: null } })
      const { topicId: privateId, directoryPath } = await registerMote(f, mintObjectId())
      await mkdir(join(directoryPath, 'knowledge'))
      const { revision: _revision, ...stored } = entry
      await writeFile(join(directoryPath, 'knowledge', entryId + '.json'), JSON.stringify({ ...stored, topicId: privateId }))
      expect((await f.client.call('topic.knowledge.read', { topicId, entryId })).entry).toEqual(entry)
      const reads = vi.spyOn(f.state, 'read')
      const results = await f.owner.call('topic.knowledge.search', { query: 'Evidence', categorySpaceId: 'local' })
      expect(results.entries).toEqual([entry])
      expect(reads).toHaveBeenCalledTimes(1)
      expect((await f.client.call('topic.ls', {})).topics.map(value => value.topicId)).toEqual([topicId])
    } finally { await f.client.dispose() }
  })

  it.each(['Home', 'Space'] as const)('keeps a Mote ID on its original %s when the short directory disappears', async identity => {
    const f = await projectFixture(), topicId = mintObjectId(), saved = join(f.root, 'saved-mote')
    try {
      const { zoneId, directoryPath, state } = await registerMote(f, topicId, identity)
      const file = join(directoryPath, 'topic.md'), bytes = await readFile(file)
      const create = () => f.client.call('topic.create', { topicId, title: 'Replacement', spaceId: 'local' })
      await rename(directoryPath, saved)
      const occupied = { code: 'TOPIC_TARGET_IS_MOTE', message: expect.stringContaining(topicId) }
      await expect(create()).rejects.toMatchObject(occupied)
      const cli = await runCompiledObjectCli(['topic', 'create', '--topic', topicId, '--title', 'Replacement'], f.env)
      expect(cli.code, cli.stdout).toBe(1)
      expect(JSON.parse(cli.stderr).error).toMatchObject(occupied)
      await expect(lstat(scratchTopicStorageRoots(f.workspace.path).topics)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await new AgentMuxSpatialStateStore(f.state.path).read()).toEqual(state)
      await rename(saved, directoryPath)
      expect((await f.client.call('topic.inspect', { topicId })).topic).toMatchObject({ topicId, zoneId, directoryPath })
      await expect(create()).rejects.toMatchObject({ code: 'TOPIC_TARGET_IS_MOTE' })
      expect(await readFile(file)).toEqual(bytes)
      expect(await f.state.read()).toEqual(state)
    } finally { await f.client.dispose() }
  })

  it('keeps both original directories when a Mote takes the ID after Topic file preparation', async () => {
    const f = await projectFixture(), peer = await fixture(f.state), topicId = mintObjectId()
    try {
      const ensure = f.scratch.ensure.bind(f.scratch)
      let winner: Awaited<ReturnType<typeof registerMote>>
      vi.spyOn(f.scratch, 'ensure').mockImplementationOnce(async (...args) => {
        const prepared = await ensure(...args)
        winner = await registerMote(peer, topicId)
        return prepared
      })
      const create = () => f.client.call('topic.create', { topicId, title: 'Retained', spaceId: 'local' })
      const occupied = { code: 'TOPIC_TARGET_IS_MOTE', message: expect.stringContaining(topicId) }
      await expect(create()).rejects.toMatchObject(occupied)
      const retained = (await f.scratch.read(f.workspace, topicId))!
      const file = join(scratchTopicPhysicalPath(f.workspace, retained), 'topic.md')
      await writeFile(file, '# Keep this draft\n')
      await expect(create()).rejects.toMatchObject(occupied)
      expect(await readFile(file, 'utf8')).toBe('# Keep this draft\n')
      expect((await peer.scratch.read(peer.workspace, topicId))?.kind).toBe('mote')
      expect(await new AgentMuxSpatialStateStore(f.state.path).read()).toEqual(winner!.state)
    } finally { await f.client.dispose() }
  })

  it.each(['Home', 'legacy Topic Space'])('keeps the original managed Topic when its directory is unavailable (ID on %s)', async source => {
    const f = await projectFixture(), topicId = mintObjectId(), saved = join(f.root, 'kept-outside-topic-storage')
    const create = (title: string) => f.client.call('topic.create', { topicId, spaceId: 'local', title })
    const cli = () => runCompiledObjectCli(['topic', 'create', '--topic', topicId, '--title', 'Retry'], f.env)
    try {
      const { topic } = await create('Original')
      const { directoryPath, zoneId } = topic
      const bytes = '# Authored findings\n\nOnly this directory holds the original text.\n'
      await writeFile(join(directoryPath, 'topic.md'), bytes)
      if (source === 'legacy Topic Space') {
        const { graph, revision } = (await f.state.read())!
        const origin = graph.resources['zone:' + zoneId] as { spaceId: string; topicId?: string }
        delete origin.topicId
        graph.spaces.push({ spaceId: origin.spaceId, hostId: 'local', kind: 'topic', name: 'Legacy', topicId, directoryPath, projectId: null })
        graph.bindings.push({ zoneId, spaceId: origin.spaceId })
        await f.state.commit({ graph, expectedRevision: revision })
      }
      const original = (await f.client.call('topic.inspect', { topicId })).topic!
      expect(original).toMatchObject({ topicId, zoneId, directoryPath, title: 'Authored findings', ownerSpaceId: 'local', contentKind: 'topic' })
      const coldRead = () => new AgentMuxSpatialStateStore(f.state.path).read()
      const before = await coldRead()
      await rename(directoryPath, saved)
      const reads = vi.spyOn(f.state, 'read'), scans = vi.spyOn(f.scratch, 'list')
      const unavailable = { code: 'TOPIC_CONTENT_UNAVAILABLE', message: expect.stringContaining(topicId) }
      if (source === 'Home') await expect(create('Retry')).rejects.toMatchObject(unavailable)
      else {
        const failed = await cli()
        expect(failed.code, failed.stdout).toBe(1)
        expect(JSON.parse(failed.stderr).error).toMatchObject(unavailable)
      }
      expect(reads).toHaveBeenCalledTimes(1)
      expect(scans).not.toHaveBeenCalled()
      await expect(lstat(directoryPath)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await readFile(join(saved, 'topic.md'), 'utf8')).toBe(bytes)
      expect(await coldRead()).toEqual(before)
      expect((await f.client.call('topic.category.ls', {})).categories).toEqual([])

      await rename(saved, directoryPath)
      const retry = await cli()
      expect(retry.code, retry.stderr).toBe(0)
      expect(JSON.parse(retry.stdout).result.topic).toEqual(original)
      expect((await create('Retry')).topic).toEqual(original)
      expect(await readFile(join(directoryPath, 'topic.md'), 'utf8')).toBe(bytes)
      expect(await coldRead()).toEqual(before)
    } finally { await f.client.dispose() }
  })

  it.each(['direct', 'alias'])('reserves an old Topic Space without a Home descriptor until its original file returns (%s)', async route => {
    const f = await projectFixture(), topicId = mintObjectId()
    const create = () => f.client.call('topic.create', { topicId, spaceId: 'local', title: 'Replacement' })
    try {
      if (route === 'alias') {
        await symlink(f.root, join(f.root, 'alias'))
        f.workspace.path = join(f.root, 'alias', 'scratch')
      }
      const original = await f.scratch.ensure(f.workspace, topicId, 'Original')
      const spaceId = topicContentSpaceId(f.workspace, original), zoneId = topicContentZoneId(f.workspace, original)
      const directoryPath = scratchTopicPhysicalPath(f.workspace, original), saved = join(f.root, 'parked')
      const bytes = '# Original findings\n\nOnly this directory holds the original text.\n'
      await writeFile(join(directoryPath, 'topic.md'), bytes)
      const { graph, revision } = (await f.state.read())!
      graph.spaces.push({ spaceId, hostId: 'local', kind: 'topic', topicId, name: 'Original', directoryPath, projectId: null })
      graph.zones.push({ zoneId, workspaceId: f.workspace.id, hostId: 'local', kind: 'home', directoryPath, branch: null })
      graph.bindings.push({ spaceId, zoneId })
      const before = await f.state.commit({ expectedRevision: revision, graph })
      await rename(directoryPath, saved)
      await expect(create()).rejects.toMatchObject({ code: 'TOPIC_CONTENT_UNAVAILABLE' })
      await expect(lstat(directoryPath)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await new AgentMuxSpatialStateStore(f.state.path).read()).toEqual(before)
      const alternate = join(f.workspace.path, basename(directoryPath))
      await rename(saved, alternate)
      await expect(create()).rejects.toMatchObject({ code: 'TOPIC_CONTENT_UNAVAILABLE' })
      expect(await f.state.read()).toEqual(before)
      await rename(alternate, saved)
      await rename(saved, directoryPath)
      expect((await create()).topic).toMatchObject({ topicId, zoneId, directoryPath, title: 'Original findings' })
      expect(await readFile(join(directoryPath, 'topic.md'), 'utf8')).toBe(bytes)
      expect((await f.state.read())!.graph.zones.filter(zone => zone.kind === 'home')).toHaveLength(1)
    } finally { await f.client.dispose() }
  })

  it.each(['directory', 'topic.md'])('cannot replace a prepared Topic if its %s disappears after preflight', async missing => {
    const f = await projectFixture(), topicId = mintObjectId(), saved = join(f.root, 'kept-original')
    try {
      const prepared = await f.scratch.ensure(f.workspace, topicId, 'Authored')
      const directory = scratchTopicPhysicalPath(f.workspace, prepared)
      const original = missing === 'directory' ? directory : join(directory, 'topic.md')
      const before = await f.state.read()
      const inspect = f.spatial.assertNewTopicId.bind(f.spatial)
      vi.spyOn(f.spatial, 'assertNewTopicId').mockImplementationOnce(async (...args) => {
        await inspect(...args)
        await rename(original, saved)
      })
      const create = () => f.client.call('topic.create', { topicId, spaceId: 'local', title: 'Replacement' })
      await expect(create()).rejects.toMatchObject({ code: 'TOPIC_CONTENT_UNAVAILABLE' })
      await expect(lstat(original)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await f.state.read()).toEqual(before)
      await rename(saved, original)
      expect((await create()).topic).toMatchObject({ topicId, directoryPath: directory, title: 'Authored' })
    } finally { await f.client.dispose() }
  })

  it('requires the original topic.md for a confirmed retry while optional metadata remains independent', async () => {
    const f = await projectFixture(), topicId = mintObjectId()
    const create = (title: string) => f.client.call('topic.create', { topicId, title, spaceId: 'local' })
    try {
      const { topic } = await create('Original')
      const file = join(topic.directoryPath, 'topic.md'), saved = join(f.root, 'authored.md')
      const bytes = '# Original body\n\nRetain these findings.\n'
      await writeFile(file, bytes)
      const before = await f.state.read()
      await rename(file, saved)
      await expect(create('Retry')).rejects.toMatchObject({ code: 'TOPIC_CONTENT_UNAVAILABLE', message: expect.stringContaining(topicId) })
      await expect(lstat(file)).rejects.toMatchObject({ code: 'ENOENT' })
      expect((await f.client.call('topic.inspect', { topicId })).topic).toMatchObject({
        topicId, zoneId: topic.zoneId, ownerSpaceId: 'local', readError: expect.any(String) })
      expect((await f.client.call('topic.ls', {})).topics).toMatchObject([{ topicId, readError: expect.any(String) }])
      await rename(saved, file)
      const plaques = join(topic.directoryPath, '.agents')
      await rename(plaques, join(f.root, 'plaques'))
      expect(await create('Retry')).toMatchObject({ diskDurability: 'confirmed', topic: {
        topicId, zoneId: topic.zoneId, title: 'Original body', ownerSpaceId: 'local', readError: expect.any(String) } })
      await expect(lstat(plaques)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await readFile(file, 'utf8')).toBe(bytes)
      expect(await new AgentMuxSpatialStateStore(f.state.path).read()).toEqual(before)
    } finally { await f.client.dispose() }
  })

  it.each(['missing alias', 'damaged identity'])('confirms the original Home and the physical Topic before acknowledging a retry · %s', async failure => {
    const f = await projectFixture(), topicId = mintObjectId()
    const create = (title: string) => f.client.call('topic.create', { topicId, title, spaceId: 'local' })
    try {
      const { topic } = await create('Original')
      const original = topic.directoryPath, relocated = join(f.workspace.path, basename(original))
      const identity = join(original, SCRATCH_DIRECTORY_IDENTITY_PATH)
      const record = await readFile(identity)
      const before = await f.state.read(), body = await readFile(join(original, 'topic.md'))
      if (failure === 'missing alias') await rename(original, relocated)
      else await writeFile(identity, '{}\n')
      const physical = failure === 'missing alias' ? relocated : original
      const observed = (await f.client.call('topic.inspect', { topicId })).topic!
      expect(observed).toMatchObject({ zoneId: topic.zoneId, title: 'Original', directoryPath: physical })
      if (failure === 'damaged identity') expect(observed.readError).toBeTruthy()
      await expect(create('Retry')).rejects.toMatchObject({ code: 'TOPIC_IDENTITY_UNCONFIRMED', message: expect.stringContaining(topicId) })
      expect(await readFile(join(physical, 'topic.md'))).toEqual(body)
      if (failure === 'missing alias') {
        await expect(lstat(original)).rejects.toMatchObject({ code: 'ENOENT' })
        await symlink(relocated, original)
      } else {
        expect(await readFile(identity, 'utf8')).toBe('{}\n')
        await writeFile(identity, record)
      }
      expect(await create('Retry')).toMatchObject({ diskDurability: 'confirmed', topic: { ...topic, directoryPath: physical } })
      expect(await new AgentMuxSpatialStateStore(f.state.path).read()).toEqual(before)
    } finally { await f.client.dispose() }
  })

  it('checks the selected Project before creating files and again before binding retained content', async () => {
    const f = await projectFixture(), topicId = mintObjectId(), code = 'PROJECT_TOPIC_TARGET_CHANGED'
    const create = (spaceId: string) => f.client.call('topic.create', { topicId, title: 'Retained', spaceId })
    try {
      await expect(create('other')).rejects.toMatchObject({ code })
      await expect(create('absent')).rejects.toMatchObject({ code })
      await expect(lstat(scratchTopicStorageRoots(f.workspace.path).topics)).rejects.toMatchObject({ code: 'ENOENT' })
      const ensure = f.scratch.ensure.bind(f.scratch)
      vi.spyOn(f.scratch, 'ensure').mockImplementationOnce(async (...args) => {
        const snapshot = await ensure(...args)
        const current = (await f.state.read())!
        current.graph.spaces[0]!.projectId = null
        await f.state.commit({ expectedRevision: current.revision, graph: current.graph })
        return snapshot
      })
      await expect(create('local')).rejects.toMatchObject({ code })
      const original = (await f.scratch.read(f.workspace, topicId))!
      const file = join(scratchTopicPhysicalPath(f.workspace, original), 'topic.md')
      await writeFile(file, '# Keep authored notes\n')
      const current = (await f.state.read())!
      expect(projectCatalog(current.graph).topics).toEqual([])
      current.graph.spaces[0]!.projectId = 'local'
      await f.state.commit({ expectedRevision: current.revision, graph: current.graph })
      expect((await create('local')).topic).toMatchObject({ topicId, ownerSpaceId: 'local', categorySpaceIds: [] })
      expect(await readFile(file, 'utf8')).toBe('# Keep authored notes\n')
    } finally { await f.client.dispose() }
  })

  it('does not promote a display to ownership after the explicit owner loses its binding', async () => {
    const f = await projectFixture(), topicId = mintObjectId()
    try {
      const { topic } = await f.client.call('topic.create', { spaceId: 'local', topicId, title: 'Research' })
      const { category } = await f.client.call('topic.category.create', { categoryId: CATEGORY, title: 'Reading' })
      await f.state.bind({ kind: 'zone-space', zoneId: topic.zoneId, spaceId: category.spaceId }, false)
      const current = await f.state.bind({ kind: 'zone-space', zoneId: topic.zoneId, spaceId: 'local' }, true)
      const original = await f.client.call('topic.inspect', { topicId })
      expect(original.topic).toMatchObject({ ownerSpaceId: null, projectSpaceIds: [category.spaceId] })
      await expect(f.client.call('topic.move', { topicId, targetSpaceId: category.spaceId, expectedRevision: current.revision }))
        .rejects.toMatchObject({ code: 'PROJECT_TOPIC_OWNER_UNKNOWN' })
      expect(await f.client.call('topic.migrate.preview', {})).toMatchObject({ topics: [], unavailable: [{ code: 'PROJECT_TOPIC_OWNER_UNKNOWN' }] })
      expect(await f.state.read()).toEqual(current)
    } finally { await f.client.dispose() }
  })

  it('claims the original unassigned Home in a folder through the CLI after removing a category display', async () => {
    const f = await projectFixture(), topicId = mintObjectId()
    try {
      const topic = await f.scratch.ensure(f.workspace, topicId, 'Unassigned')
      const spaceId = topicContentSpaceId(f.workspace, topic), zoneId = topicContentZoneId(f.workspace, topic)
      const directoryPath = scratchTopicPhysicalPath(f.workspace, topic)
      const { category } = await f.client.call('topic.category.create', { categoryId: CATEGORY, title: 'Display' })
      const { graph, revision } = (await f.state.read())!
      graph.zones.push({ zoneId, workspaceId: f.workspace.id, kind: 'home', hostId: f.workspace.hostId, directoryPath, branch: null })
      graph.resources['zone:' + zoneId] = { spaceId, workspaceId: f.workspace.id, contentKind: 'topic', topicId }
      graph.bindings.push({ spaceId: 'local', zoneId })
      const before = await f.state.commit({ graph, expectedRevision: revision })
      const binding = { kind: 'zone-space' as const, spaceId: category.spaceId, zoneId }
      await f.client.call('space.bind', { binding })
      expect((await f.client.call('topic.inspect', { topicId })).topic).toMatchObject({
        zoneId, ownerSpaceId: null, projectSpaceIds: ['local', category.spaceId] })
      await f.client.call('space.unbind', { binding })
      const detached = (await new AgentMuxSpatialStateStore(f.state.path).read())!
      expect(detached.graph.bindings).toEqual(before.graph.bindings)
      const result = await runCompiledObjectCli(['topic', 'move', '--topic', topicId, '--to-space', 'local',
        '--revision', String(detached.revision)], f.env)
      expect(result.code, result.stderr).toBe(0)
      expect(JSON.parse(result.stdout).result.topic).toMatchObject({ topicId, zoneId, directoryPath, ownerSpaceId: 'local',
        projectSpaceIds: ['local'], categorySpaceIds: [] })
      const saved = (await new AgentMuxSpatialStateStore(f.state.path).read())!
      expect(saved.graph.bindings).toEqual(before.graph.bindings)
      expect(projectCatalog(saved.graph).topics).toMatchObject([{ topicId, zoneId, ownerSpaceId: 'local' }])
    } finally { await f.client.dispose() }
  })

  it('checks the original Project Topic ID before creating any local category or Topic files through RPC or CLI', async () => {
    const f = await projectFixture(), topicId = mintObjectId(), otherId = mintObjectId()
    try {
      const original = await f.createDirectory(topicId)
      const remote = await f.createDirectory(otherId, 'other')
      await f.client.call('space.project-topic.archive', { spaceId: remote.spaceId, topicId: otherId,
        expectedRevision: remote.revision, archived: true, confirmation: 'archive' })
      const before = await f.state.read(), occupied = { code: 'SPACE_TARGET_CHANGED' }
      await expect(f.client.call('topic.create', { topicId, title: 'Another title' })).rejects.toMatchObject(occupied)
      const cli = await runCompiledObjectCli(['topic', 'create', '--topic', otherId, '--title', 'Index'], f.env)
      expect(cli.code).toBe(1)
      expect(JSON.parse(cli.stderr).error).toMatchObject(occupied)
      await expect(lstat(scratchTopicStorageRoots(f.workspace.path).topics)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await f.state.read()).toEqual(before)
      const managed = await f.client.call('topic.create', { topicId: mintObjectId(), title: 'Index' })
      await expect(f.createDirectory(managed.topic.topicId)).rejects.toMatchObject(occupied)
      const catalog = await f.client.call('project.ls', {})
      expect(catalog.topics).toHaveLength(3)
      expect(catalog.topics).toContainEqual(expect.objectContaining({ topicId, source: 'directory', zoneId: original.zoneId }))
      expect(catalog.topics).toContainEqual(expect.objectContaining({ topicId: managed.topic.topicId, source: 'managed', zoneId: managed.topic.zoneId }))
    } finally { await f.client.dispose() }
  })

  it('keeps authored files when a directory Topic takes the ID after preflight and before Core registration', async () => {
    const f = await projectFixture(), topicId = mintObjectId()
    try {
      const ensure = f.scratch.ensure.bind(f.scratch)
      vi.spyOn(f.scratch, 'ensure').mockImplementationOnce(async (...args) => {
        const topic = await ensure(...args)
        await f.createDirectory(topicId)
        return topic
      })
      const occupied = { code: 'SPACE_TARGET_CHANGED' }
      await expect(f.owner.call('topic.create', { topicId, title: 'Original' })).rejects.toMatchObject(occupied)
      const before = await f.state.read(), retained = (await f.scratch.read(f.workspace, topicId))!
      const file = join(scratchTopicPhysicalPath(f.workspace, retained), 'topic.md')
      await writeFile(file, '# Keep this draft\n')
      await expect(f.client.call('topic.create', { topicId, title: 'Retry' })).rejects.toMatchObject(occupied)
      await expect(f.spatial.ensureTopic(retained)).rejects.toMatchObject(occupied)
      expect(await readFile(file, 'utf8')).toBe('# Keep this draft\n')
      expect(await f.state.read()).toEqual(before)
      expect((await f.client.call('project.ls', {})).topics).toMatchObject([{ topicId, source: 'directory' }])
    } finally { await f.client.dispose() }
  })

  it('keeps the first managed Home when a competing registration wins after file preparation', async () => {
    const f = await projectFixture(), peer = await fixture(f.state), topicId = mintObjectId()
    const create = () => f.client.call('topic.create', { topicId, title: 'Retained', spaceId: 'local' })
    const register = () => peer.owner.call('topic.create', { topicId, title: 'Winner', spaceId: 'local' })
    try {
      const ensure = f.scratch.ensure.bind(f.scratch)
      vi.spyOn(f.scratch, 'ensure').mockImplementationOnce(async (...args) => {
        const prepared = await ensure(...args)
        await register()
        return prepared
      })
      const occupied = { code: 'TOPIC_CONTENT_UNAVAILABLE', message: expect.stringContaining(topicId) }
      await expect(create()).rejects.toMatchObject(occupied)
      const { topic } = await register()
      const saved = await f.state.read()
      expect((await f.client.call('project.ls', {})).topics).toMatchObject([{ topicId, zoneId: topic.zoneId, source: 'managed' }])
      const retained = (await f.scratch.read(f.workspace, topicId))!
      const directory = scratchTopicPhysicalPath(f.workspace, retained)
      expect(directory).not.toBe(topic.directoryPath)
      await expect(create()).rejects.toMatchObject(occupied)
      expect(await readFile(join(directory, 'topic.md'), 'utf8')).toContain('# Retained')
      expect(await readFile(join(topic.directoryPath, 'topic.md'), 'utf8')).toContain('# Winner')
      expect(await new AgentMuxSpatialStateStore(f.state.path).read()).toEqual(saved)
    } finally { await f.client.dispose() }
  })

  it('reopens existing managed content when an older graph also holds a directory Topic with its ID', async () => {
    const f = await projectFixture(), topicId = mintObjectId()
    try {
      const original = await f.client.call('topic.create', { topicId, title: 'Original' })
      const current = (await f.state.read())!, graph = structuredClone(current.graph)
      const zoneId = projectTopicZoneId(topicId)
      graph.zones.push({ ...graph.zones[0]!, zoneId, projectTopic: { topicId, title: 'Old directory Topic' } })
      graph.bindings.push({ spaceId: 'local', zoneId })
      const before = await f.state.commit({ expectedRevision: current.revision, graph })
      const retry = await f.client.call('topic.create', { topicId, title: 'Retry' })
      expect(retry.topic).toMatchObject({ zoneId: original.topic.zoneId, title: 'Original' })
      expect((await f.client.call('topic.inspect', { topicId })).topic).toEqual(retry.topic)
      const retained = (await f.scratch.read(f.workspace, topicId))!
      expect((await f.spatial.ensureTopic(retained)).zoneId).toBe(original.topic.zoneId)
      expect((await f.client.call('project.ls', {})).topics.map(topic => topic.zoneId)).toEqual(expect.arrayContaining([original.topic.zoneId, zoneId]))
      expect(await f.state.read()).toEqual(before)
    } finally { await f.client.dispose() }
  })

  it.each(['orphan', 'conflicting Space'])('retains original work when discovery meets a directory ID with a disputed descriptor (%s)', async mode => {
    const { f, topicId, base, directory, content, file, other, zoneId, spaceId } = await desktopProjectFixture()
    const orphan = mode === 'orphan'
    const graph = orphan ? directory : desktopSpatialGraph({ ...base, spaceZoneBindings: desktopBindingsFromSpatial(directory) }, [content])
    graph.resources['zone:' + zoneId] = { spaceId, workspaceId: f.workspace.id, topicId, contentKind: 'topic', draft: 'Keep the original' }
    if (orphan) graph.bindings.push({ zoneId, spaceId: directory.bindings[0]!.spaceId })
    else graph.spaces.find(space => space.spaceId === spaceId)!.topicId = mintObjectId()
    const workface = graph.zones.find(zone => zone.zoneId === (orphan ? projectTopicZoneId(topicId) : zoneId))!
    const tabId = mintObjectId(), regionId = mintObjectId()
    graph.tabs.push({ tabId, regionIds: [regionId], name: null, workspaceId: workface.workspaceId, zoneId: workface.zoneId })
    graph.regions.push({ regionId, tabId, kind: 'agent', agentSessionId: mintObjectId(), runId: mintObjectId(),
      execution: { hostId: 'local', cwd: workface.directoryPath! } })
    graph.layouts[workface.workspaceId] = createWorkspaceLayout(mintObjectId(), [tabId])
    graph.tabLayouts[tabId] = { root: { type: 'leaf', regionId }, activeRegionId: regionId }
    const initial = await f.state.commit({ expectedRevision: 0, graph })
    const store = new AgentMuxSpatialStateStore(f.state.path)
    expect(await store.read()).toEqual(initial)
    const persistence = new DesktopSpatialPersistence({ read: () => store.readForLayout(), commit: input => store.commit(input),
      onChange: listener => store.subscribe(listener) }, error => { throw error })
    const original = (await persistence.read())!.graph, disconnect = persistence.connect(() => {})
    try {
      expect(projectCatalog(original).topics.map(topic => topic.source)).toEqual(['directory'])
      const topics = await f.owner.listDirectoryTopics(f.workspace)
      const projected = persistence.capture({ ...base, spaceZoneBindings: desktopBindingsFromSpatial(original),
        scratchTopicSnapshots: { [f.workspace.id]: { topics, scope: f.workspace.path, revision: 1, error: null, reading: false } } })
      persistence.stage(projected)
      await persistence.flush()
      const saved = (await new AgentMuxSpatialStateStore(f.state.path).read())!.graph
      const catalog = projectCatalog(saved).topics
      expect(catalog.filter(topic => topic.topicId === topicId).map(topic => topic.source)).toEqual(['directory'])
      expect(catalog).toContainEqual(expect.objectContaining({ topicId: other.id, source: 'managed' }))
      expect(saved.resources['zone:' + zoneId]).toEqual(original.resources['zone:' + zoneId])
      expect(saved.zones.find(zone => zone.zoneId === zoneId)).toEqual(original.zones.find(zone => zone.zoneId === zoneId))
      expect(saved.spaces.find(space => space.spaceId === spaceId)).toEqual(original.spaces.find(space => space.spaceId === spaceId))
      expect(saved.bindings.filter(binding => binding.zoneId === zoneId)).toEqual(original.bindings.filter(binding => binding.zoneId === zoneId))
      expect(saved.tabs).toEqual(original.tabs)
      expect(saved.regions).toEqual(original.regions)
      expect(saved.layouts).toEqual(original.layouts)
      expect(saved.tabLayouts).toEqual(original.tabLayouts)
      expect(await readFile(file, 'utf8')).toBe('# Readable draft\n')
    } finally { disconnect(); persistence.dispose() }
  })

  it.each(['before scan', 'in a category', 'during save', 'original descriptor', 'already registered'])('keeps a directory Topic ID on Desktop save with managed files %s', async timing => {
    const { f, topicId, base, config, initial, directory, content, directoryPath, file, other, zoneId, spaceId } = await desktopProjectFixture()
    const descriptor = { spaceId, workspaceId: 'unconfirmed', contentKind: 'topic', topicId, draft: 'Retain the original' }
    const before = timing === 'during save' ? initial : timing === 'already registered' || timing === 'original descriptor'
      ? desktopSpatialGraph({ ...base, spaceZoneBindings: desktopBindingsFromSpatial(directory) }, [content], null)
      : directory
    if (timing === 'original descriptor') before.resources['zone:' + zoneId] = descriptor
    await f.state.commit({ expectedRevision: 0, graph: before })
    const warnings: unknown[] = []
    const persistence = new DesktopSpatialPersistence({ read: () => f.state.readForLayout(), commit: async input => {
      if (timing === 'during save' && input.expectedRevision === 1) await f.state.commit({ expectedRevision: 1, graph: directory })
      return f.state.commit(input)
    }, onChange: listener => f.state.subscribe(listener) }, error => warnings.push(error))
    const saved = (await persistence.read())!, disconnect = persistence.connect(() => {})
    try {
      if (timing === 'already registered') {
        expect(saved.graph.resources['zone:' + zoneId]).not.toHaveProperty('topicId')
        const retried = await f.owner.call('topic.create', { topicId, title: 'Do not replace' })
        expect(retried.topic).toMatchObject({ zoneId, title: 'Readable draft', contentKind: 'topic' })
        expect((await f.owner.call('topic.inspect', { topicId })).topic).toEqual(retried.topic)
        expect(await f.state.read()).toEqual(saved)
      }
      const topics = await f.owner.listDirectoryTopics(f.workspace)
      const observed = topics.find(topic => topic.id === topicId)!
      expect(observed.title).toBe('Readable draft')
      expect(observed.readError).toBeUndefined()
      const category = timing === 'in a category' ? await f.owner.ensureDefaultCategoryContent() : null
      const spaceZoneBindings = desktopBindingsFromSpatial(saved.graph)
      if (category) spaceZoneBindings[zoneId] = { spaceId, workspaceId: f.workspace.id, topicId, contentKind: 'topic', relations: { [category.spaceId]: true } }
      const workbench = { ...base, spaceZoneBindings, topicCategories: category ? [category] : [],
        scratchTopicSnapshots: { [f.workspace.id]: { topics, scope: f.workspace.path, revision: 1, error: null, reading: false } } }
      const captured = persistence.capture(workbench)
      if (category) expect(captured.spaces.some(space => space.spaceId === spaceId)).toBe(false)
      if (timing === 'before scan' || category) expect(captured.resources['zone:' + zoneId]).not.toHaveProperty('contentKind')
      persistence.stage(captured)
      await persistence.flush()
      const restored = (await new AgentMuxSpatialStateStore(f.state.path).read())!.graph
      const catalog = projectCatalog(restored).topics
      const matches = catalog.filter(topic => topic.topicId === topicId)
      expect(matches.map(topic => topic.source).sort()).toEqual(timing === 'already registered' ? ['directory', 'managed'] : ['directory'])
      expect(matches.find(topic => topic.source === 'directory')?.zoneId).toBe(projectTopicZoneId(topicId))
      expect(catalog).toContainEqual(expect.objectContaining({ topicId: other.id, source: 'managed' }))
      expect(restored.zones).toContainEqual(expect.objectContaining({ zoneId, directoryPath }))
      if (timing === 'original descriptor') expect(restored.resources['zone:' + zoneId]).toEqual(descriptor)
      else if (timing !== 'already registered') {
        expect(restored.spaces.some(space => space.topicId === topicId)).toBe(false)
        expect(restored.resources['zone:' + zoneId]).not.toHaveProperty('contentKind')
        expect(restored.resources['zone:' + zoneId]).not.toHaveProperty('topicId')
      }
      const files = new FileReadOwner({ workspace: () => f.workspace, files: f.files, catalog: async () => null,
        exactZone: (zoneId, spaceId) => f.state.readSpaceZone(zoneId, spaceId),
        topicForDirectory: (workspace, path) => f.scratch.readForDirectory(workspace, path) })
      const read = await files.read({ zoneId, path: 'topic.md',
        expectedResource: { hostId: f.workspace.hostId, workspaceId: f.workspace.id, workspacePath: f.workspace.path } })
      expect(read).toMatchObject({ resource: { zoneId, zonePath: directoryPath }, result: { status: 'read', document: { content: '# Readable draft\n' } } })
      persistence.stage(persistence.capture({ ...workbench, spaceZoneBindings: desktopBindingsFromSpatial(restored, config) }))
      await persistence.flush()
      const again = (await f.state.read())!.graph
      expect(new Map(projectCatalog(again).topics.map(topic => [topic.zoneId, topic]))).toEqual(new Map(catalog.map(topic => [topic.zoneId, topic])))
      if (timing === 'original descriptor') expect(again.resources['zone:' + zoneId]).toEqual(descriptor)
      else if (timing !== 'already registered') expect(again.resources['zone:' + zoneId]).not.toHaveProperty('contentKind')
      const settled = await f.state.read()
      persistence.stage(persistence.capture({ ...workbench, spaceZoneBindings: desktopBindingsFromSpatial(again, config) }))
      await persistence.flush()
      expect(await f.state.read()).toEqual(settled)
      expect(await readFile(file, 'utf8')).toBe('# Readable draft\n')
      expect(warnings).toEqual([])
    } finally { disconnect(); persistence.dispose() }
  })

  it('preserves original directory coverage issues alongside confirmed Topics through RPC and the shipping CLI', async () => {
    const f = await fixture(), socketPath = join(f.root, 'partial.sock')
    const server = new AgentMuxControlServer({ socketPath, spatialState: f.state, coreClients: () => [], topics: f.owner })
    servers.push(server); await server.start()
    const topicId = 'view:directory-coverage'
    await f.owner.call('topic.create', { topicId, title: 'Readable topic' })
    const motes = scratchTopicStorageRoots(f.workspace.path).motes
    await mkdir(motes, { recursive: true })
    const brokenEntry = join(motes, '1234567890abcdef')
    await writeFile(brokenEntry, 'The short Mote directory is temporarily unreadable.')
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
    try {
      const env = objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + socketPath })
      const result = await client.call('topic.ls', {})
      expect(result.topics.map(value => value.topicId)).toEqual([topicId])
      expect(result.unavailable).toEqual([expect.objectContaining({ code: 'TOPIC_SCOPE_UNCONFIRMED', message: expect.stringContaining('1234567890abcdef: The short Mote path is not a regular object.') })])
      const listed = await runCompiledObjectCli(['topic', 'ls'], env)
      expect(listed.code, listed.stderr).toBe(0)
      expect(JSON.parse(listed.stdout).result).toEqual(result)
      const help = await runCompiledObjectCli(['topic', 'ls', '--help'], env)
      expect(help.stdout).toContain('Retry the same scope')
      await rm(brokenEntry)
      expect(await client.call('topic.ls', {})).toEqual({ topics: result.topics, unavailable: [] })
    } finally { await client.dispose() }
  }, 30000)

  it('reports same-source Topic and Category placeholders through public RPC until their files recover', async () => {
    const f = await fixture(), socketPath = join(f.root, 'placeholders.sock')
    const server = new AgentMuxControlServer({ socketPath, spatialState: f.state, coreClients: () => [], topics: f.owner })
    servers.push(server); await server.start()
    const topicId = 'view:retained-original'
    const { category } = await f.owner.call('topic.category.create', { categoryId: CATEGORY, title: 'Original category' })
    const { topic } = await f.owner.call('topic.create', { topicId, title: 'Original topic', categoryId: CATEGORY })
    const categoryFile = join(category.directoryPath, 'category.md'), topicFile = join(topic.directoryPath, 'topic.md')
    await rm(categoryFile); await rm(topicFile)
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
    try {
      const categories = await client.call('topic.category.ls', {})
      const topics = await client.call('topic.ls', {})
      const categoryOrigin = { categoryId: CATEGORY, hostId: category.hostId, spaceId: category.spaceId, directoryPath: category.directoryPath }
      const topicOrigin = { topicId, hostId: topic.hostId, zoneId: topic.zoneId, directoryPath: topic.directoryPath, categorySpaceIds: [category.spaceId] }
      expect(categories.categories).toContainEqual(expect.objectContaining({ ...categoryOrigin, title: CATEGORY, revision: null, readError: expect.any(String) }))
      expect(categories.unavailable).toContainEqual(expect.objectContaining({ source: CATEGORY }))
      expect(topics.topics).toContainEqual(expect.objectContaining({ ...topicOrigin, title: topicId, summary: '', readError: expect.stringContaining('topic.md') }))
      expect(topics.unavailable).toContainEqual(expect.objectContaining({ source: topicId }))
      await writeFile(categoryFile, '# Recovered category\n')
      await writeFile(topicFile, '# Recovered topic\n\nRecovered summary.\n')
      const recoveredCategories = await client.call('topic.category.ls', {})
      const recoveredTopics = await client.call('topic.ls', {})
      expect(recoveredCategories.categories).toContainEqual(expect.objectContaining({ ...categoryOrigin, title: 'Recovered category' }))
      expect(recoveredCategories.unavailable).toEqual([])
      expect(recoveredTopics.topics).toContainEqual(expect.objectContaining({ ...topicOrigin, title: 'Recovered topic', summary: 'Recovered summary.' }))
      expect(recoveredTopics.unavailable).toEqual([])
    } finally { await client.dispose() }
  })

  it('round trips new short Category, Topic and entry IDs through original files, public RPC and the shipping CLI beside old IDs', async () => {
    const f = await fixture(), socketPath = join(f.root, 'short-ids.sock')
    const server = new AgentMuxControlServer({ socketPath, spatialState: f.state, coreClients: () => [], topics: f.owner })
    servers.push(server); await server.start()
    const env = objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + socketPath })
    const categoryId = 'AbCdEfGh1234', topicId = 'BcDeFgHi2345', entryId = 'CdEfGhJk3456'
    await f.owner.call('topic.category.create', { categoryId: CATEGORY, title: 'Original UUID category' })
    await f.owner.call('topic.create', { topicId: 'view:original-topic', title: 'Original prefixed topic' })
    const category = await runCompiledObjectCli(['topic', 'category', 'create', '--category', categoryId, '--title', 'Short category'], env)
    expect(category.code, category.stderr).toBe(0)
    const created = await runCompiledObjectCli(['topic', 'create', '--topic', topicId, '--category', categoryId, '--title', 'Short topic'], env)
    expect(created.code, created.stderr).toBe(0)
    const topic = JSON.parse(created.stdout).result.topic
    expect(topic.directoryPath).toContain('topic--' + topicId)
    const input = join(f.root, 'entry.json')
    await writeFile(input, JSON.stringify({ topicId, entryId, title: 'Saved short entry', content: 'retained identity finding',
      form: 'derived', certainty: 'fact', sources: [{ kind: 'topic', topicId: 'view:original-topic' }], expectedRevision: null }))
    const write = await runCompiledObjectCli(['topic', 'knowledge', 'write', '--input', input], env)
    expect(write.code, write.stderr).toBe(0)
    const read = await runCompiledObjectCli(['topic', 'knowledge', 'read', '--topic', topicId, '--entry', entryId], env)
    expect(read.code, read.stderr).toBe(0)
    expect(JSON.parse(read.stdout).result.entry).toEqual(JSON.parse(write.stdout).result.entry)
    const categories = (await f.owner.call('topic.category.ls', {})).categories
    expect(categories.map(item => item.categoryId)).toEqual(expect.arrayContaining([CATEGORY, categoryId]))
    const listed = await f.owner.call('topic.knowledge.ls', { topicId })
    expect(listed.entries.map(item => item.entryId)).toEqual([entryId])
    expect((await f.owner.call('topic.ls', {})).topics.map(item => item.topicId)).toEqual(expect.arrayContaining(['view:original-topic', topicId]))
    const disk = await readFile(join(topic.directoryPath, 'knowledge', entryId + '.json'), 'utf8')
    expect(JSON.parse(disk).entryId).toBe(entryId)
    const repeat = await runCompiledObjectCli(['topic', 'create', '--topic', topicId, '--title', 'Do not replace'], env)
    expect(repeat.code, repeat.stderr).toBe(0)
    expect(JSON.parse(repeat.stdout).result.topic.directoryPath).toBe(topic.directoryPath)
    expect(await readFile(join(topic.directoryPath, 'knowledge', entryId + '.json'), 'utf8')).toBe(disk)
    for (const invalid of ['../escape', 'AbCdEfGh123/', 'AbCdEfGh1230'])
      await expect(f.owner.call('topic.knowledge.read', { topicId, entryId: invalid })).rejects.toThrow()
  }, 30000)

  it('resumes the same public CLI Topic identity after content was written but the Core CAS conflicted', async () => {
    const f = await fixture(), topicId = 'view:interrupted-create', socketPath = join(f.root, 'rpc.sock')
    const commit = f.state.commit.bind(f.state)
    let interrupted = false
    vi.spyOn(f.state, 'commit').mockImplementation(async input => {
      if (!interrupted && Object.values(input.graph.resources).some(value => value && typeof value === 'object' && !Array.isArray(value) && value.topicId === topicId)) {
        interrupted = true
        const current = (await f.state.read())!
        const graph = structuredClone(current.graph)
        graph.resources['concurrent:original-edit'] = { text: 'Keep this independent edit' }
        await commit({ expectedRevision: current.revision, graph })
      }
      return commit(input)
    })
    const server = new AgentMuxControlServer({ socketPath, spatialState: f.state, coreClients: () => [], topics: f.owner })
    servers.push(server); await server.start()
    const env = objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + socketPath })
    const first = await runCompiledObjectCli(['topic', 'create', '--topic', topicId, '--title', 'Original findings'], env)
    expect(first.code).toBe(1)
    expect(JSON.parse(first.stderr)).toMatchObject({ error: { code: 'SPATIAL_STATE_CONFLICT' } })
    const retained = (await f.scratch.read(f.workspace, topicId))!
    const directory = scratchTopicPhysicalPath(f.workspace, retained)
    const originalBody = await readFile(join(directory, 'topic.md'), 'utf8')
    const originalWiki = await readFile(join(directory, '.agentmux/topic-wiki.md'), 'utf8')
    expect(originalBody).toContain('# Original findings')
    expect((await f.spatial.inspect(retained)).contentKind).toBeUndefined()
    // Authored bytes left after the failed operation must not be replaced on retry.
    await writeFile(join(directory, 'topic.md'), originalBody + '\nRetained authored paragraph.\n')
    const retried = await runCompiledObjectCli(['topic', 'create', '--topic', topicId, '--title', 'Do not replace the original'], env)
    expect(retried.code, retried.stderr).toBe(0)
    const result = JSON.parse(retried.stdout).result
    const category = (await f.owner.call('topic.category.ls', {})).categories.find(item => item.categoryId === UNCLASSIFIED_TOPIC_CATEGORY_ID)!
    expect(result).toMatchObject({ diskDurability: 'confirmed', topic: { topicId, title: 'Original findings', directoryPath: directory, categorySpaceIds: [category.spaceId] } })
    expect((await f.spatial.inspect(retained)).contentKind).toBe('topic')
    expect(await readFile(join(directory, 'topic.md'), 'utf8')).toBe(originalBody + '\nRetained authored paragraph.\n')
    expect(await readFile(join(directory, '.agentmux/topic-wiki.md'), 'utf8')).toBe(originalWiki)
    expect((await f.state.read())!.graph.resources['concurrent:original-edit']).toEqual({ text: 'Keep this independent edit' })
    expect((await f.owner.call('topic.ls', {})).topics.map(item => item.topicId)).toEqual([topicId])
    expect(await f.owner.call('topic.knowledge.read', { topicId, entryId: CATEGORY })).toEqual({ entry: null })
  })
  it('does not recover creation by reclassifying an original Core Mote or another content kind', async () => {
    for (const contentKind of ['mote', 'note']) {
      const f = await fixture(), topicId = 'view:original-' + contentKind
      const created = await f.owner.call('topic.create', { topicId, title: 'Original' })
      const current = (await f.state.read())!, graph = structuredClone(current.graph)
      graph.resources['zone:' + created.topic.zoneId] = { topicId, workspaceId: f.workspace.id, contentKind }
      await f.state.commit({ expectedRevision: current.revision, graph })
      const before = (await f.state.read())!, topic = (await f.scratch.read(f.workspace, topicId))!
      const bytes = await readFile(join(created.topic.directoryPath, 'topic.md'), 'utf8')
      const code = contentKind === 'mote' ? 'TOPIC_TARGET_IS_MOTE' : 'TOPIC_IDENTITY_UNCONFIRMED'
      await expect(f.owner.call('topic.create', { topicId, title: 'Wrong replacement' })).rejects.toMatchObject({ code })
      await expect(f.spatial.ensureTopic(topic)).rejects.toMatchObject({ code })
      expect(await f.state.read()).toEqual(before)
      expect(await readFile(join(created.topic.directoryPath, 'topic.md'), 'utf8')).toBe(bytes)
    }
  })
  it('keeps unconfirmed original content out of creation recovery', async () => {
    const f = await fixture(), topicId = 'view:unknown-kind'
    const topic = await f.scratch.ensure(f.workspace, topicId, 'Retained')
    await symlink(join(f.root, 'missing-soul'), join(scratchTopicPhysicalPath(f.workspace, topic), MOTE_SOUL_PATH))
    expect((await f.scratch.read(f.workspace, topicId))!.kind).toBeUndefined()
    await expect(f.owner.call('topic.create', { topicId, title: 'Do not guess' })).rejects.toMatchObject({ code: 'TOPIC_IDENTITY_UNCONFIRMED' })
    expect(await f.state.read()).toBeNull()
    expect(await readFile(join(scratchTopicPhysicalPath(f.workspace, topic), 'topic.md'), 'utf8')).toContain('# Retained')
  })
  it('refuses a classification write over the original Core Mote when its SOUL file is missing', async () => {
    const f = await fixture(), topicId = 'view:retained-mote'
    const created = await f.owner.call('topic.create', { topicId, title: 'Original Mote' })
    const target = await f.owner.call('topic.category.create', { categoryId: CATEGORY, title: 'Destination' })
    const current = (await f.state.read())!, graph = structuredClone(current.graph)
    const contentId = (graph.resources['zone:' + created.topic.zoneId] as { spaceId: string }).spaceId
    graph.resources['zone:' + created.topic.zoneId] = { ...graph.resources['zone:' + created.topic.zoneId] as object, contentKind: 'mote' }
    graph.spaces.push({ spaceId: contentId, kind: 'mote', topicId, hostId: 'local', directoryPath: created.topic.directoryPath, projectId: null, name: 'Original Mote' })
    graph.bindings.push({ spaceId: contentId, zoneId: created.topic.zoneId })
    await f.state.commit({ expectedRevision: current.revision, graph })
    const before = (await f.state.read())!, bytes = await readFile(join(created.topic.directoryPath, 'topic.md'))
    const topic = (await f.scratch.read(f.workspace, topicId))!
    expect(topic.kind).toBe('topic')
    expect(topic.readError).toBeUndefined()
    await expect(f.spatial.ensureTopic(topic, CATEGORY)).rejects.toMatchObject({ code: 'TOPIC_TARGET_IS_MOTE' })
    await expect(f.owner.call('topic.move', { topicId, categoryId: target.category.categoryId, expectedRevision: before.revision }))
      .rejects.toMatchObject({ code: 'TOPIC_TARGET_IS_MOTE' })
    expect(await f.state.read()).toEqual(before)
    expect(await readFile(join(created.topic.directoryPath, 'topic.md'))).toEqual(bytes)
    expect((await f.owner.call('topic.inspect', { topicId })).topic).toMatchObject({ contentKind: 'mote', zoneId: created.topic.zoneId })
    expect(await f.owner.call('topic.knowledge.read', { topicId, entryId: CATEGORY })).toEqual({ entry: null })
  })
  it.each([
    { contentKind: 'topic', topicId: 'view:another-topic', workspaceId: SCRATCH_WORKSPACE_ID },
    { contentKind: 'topic', topicId: 'view:retained-topic', workspaceId: 'other-workspace' },
    { contentKind: 'topic', topicId: 'view:retained-topic', workspaceId: SCRATCH_WORKSPACE_ID, spaceId: 'another-content-identity' },
    { contentKind: 'note' }, [], 'unknown-resource'
  ])('classification and creation preserve the same contradictory original identity: %j', async original => {
    const f = await fixture(), topicId = 'view:retained-topic'
    const created = await f.owner.call('topic.create', { topicId, title: 'Retained' })
    await f.owner.call('topic.category.create', { categoryId: CATEGORY, title: 'Destination' })
    const current = (await f.state.read())!, graph = structuredClone(current.graph)
    graph.resources['zone:' + created.topic.zoneId] = original
    await f.state.commit({ expectedRevision: current.revision, graph })
    const before = (await f.state.read())!, topic = (await f.scratch.read(f.workspace, topicId))!
    await expect(f.spatial.ensureTopic(topic, CATEGORY)).rejects.toMatchObject({ code: 'TOPIC_IDENTITY_UNCONFIRMED' })
    await expect(f.owner.call('topic.move', { topicId, categoryId: CATEGORY, expectedRevision: before.revision }))
      .rejects.toMatchObject({ code: 'TOPIC_IDENTITY_UNCONFIRMED' })
    expect(await f.state.read()).toEqual(before)
  })
  it.each([
    { contentKind: 'topic', topicId: 'view:foreign-owner', workspaceId: SCRATCH_WORKSPACE_ID },
    { contentKind: 'topic', topicId: 'view:foreign-resource', workspaceId: 'foreign-workspace' },
    [],
    'unknown-resource'
  ])('preserves a contradictory original resource during creation recovery: %j', async original => {
    const f = await fixture(), topicId = 'view:foreign-resource'
    const created = await f.owner.call('topic.create', { topicId, title: 'Original' })
    const current = (await f.state.read())!, graph = structuredClone(current.graph)
    graph.resources['zone:' + created.topic.zoneId] = original
    await f.state.commit({ expectedRevision: current.revision, graph })
    const before = await f.state.read(), body = await readFile(join(created.topic.directoryPath, 'topic.md'), 'utf8')
    await expect(f.owner.call('topic.create', { topicId, title: 'Do not replace' })).rejects.toMatchObject({ code: 'TOPIC_IDENTITY_UNCONFIRMED' })
    expect(await f.state.read()).toEqual(before)
    expect(await readFile(join(created.topic.directoryPath, 'topic.md'), 'utf8')).toBe(body)
  })
  it('retains one Project when a registered directory also holds a managed category description', async () => {
    const f = await fixture(), topicId = mintObjectId()
    const { spaceId, directoryPath, hostId } = f.owner.categoryDescriptor(CATEGORY, 'Original')
    const folder = { spaceId, directoryPath, hostId, projectId: 'registered', kind: 'folder' as const, name: 'Original' }
    const root = { zoneId: 'directory', workspaceId: 'source', kind: 'directory' as const, directoryPath, hostId, branch: null }
    await f.state.commit({ expectedRevision: 0, graph: { spaces: [folder], zones: [root], bindings: [{ zoneId: root.zoneId, spaceId }],
      tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: {} } })
    const { category } = await f.owner.call('topic.category.create', { categoryId: CATEGORY, title: 'Original' })
    const { topic } = await f.owner.call('topic.create', { topicId, categoryId: CATEGORY, title: 'Draft' })
    await f.owner.call('topic.category.rename', { categoryId: CATEGORY, title: 'Renamed', expectedRevision: category.revision! })
    const graph = (await new AgentMuxSpatialStateStore(f.state.path).read())!.graph
    expect(graph.spaces).toEqual([{ ...folder, name: 'Renamed' }])
    expect(graph.zones).toContainEqual(root)
    expect(projectCatalog(graph)).toMatchObject({
      projects: [{ spaceId, projectId: 'registered', categoryId: CATEGORY, directoryZoneIds: [root.zoneId], ownedTopicZoneIds: [topic.zoneId] }],
      topics: [{ topicId, zoneId: topic.zoneId, ownerSpaceId: spaceId, source: 'managed' }]
    })
    const inspected = (await f.owner.call('topic.inspect', { topicId })).topic!
    expect(inspected).toMatchObject({ ownerSpaceId: spaceId, projectSpaceIds: [spaceId], categorySpaceIds: [spaceId] })
    expect((await f.owner.call('topic.ls', { categoryId: CATEGORY })).topics).toEqual([inspected])
  })

  it('keeps category directory identity and rejects stale title saves through the original file CAS', async () => {
    const f = await fixture()
    const first = await f.owner.call('topic.category.create', { categoryId: CATEGORY, title: '工作' })
    const source = await readFile(join(first.category.directoryPath, 'category.md'), 'utf8')
    const renamed = await f.owner.call('topic.category.rename', { categoryId: CATEGORY, title: '学习', expectedRevision: first.category.revision! })
    expect(renamed.category).toMatchObject({ categoryId: CATEGORY, spaceId: first.category.spaceId, directoryPath: first.category.directoryPath, title: '学习' })
    await expect(f.owner.call('topic.category.rename', { categoryId: CATEGORY, title: 'stale', expectedRevision: first.category.revision! })).rejects.toMatchObject({ code: 'TOPIC_CONTENT_CONFLICT' })
    expect(await readFile(join(first.category.directoryPath, 'category.md'), 'utf8')).toBe('# 学习\n')
    expect(source).toBe('# 工作\n')
    expect((await f.state.read())!.graph.spaces.find(space => space.spaceId === first.category.spaceId)?.name).toBe('学习')
  })
  it.each(['Literal $& title', 'Literal $` title', "Literal $' title", 'Literal $$ title'])('saves the exact literal category title: %s', async title => {
    const f = await fixture(), first = await f.owner.call('topic.category.create', { categoryId: CATEGORY, title: 'Original' })
    const body = '# Original\n\nKeep original context and references.\n'
    await writeFile(join(first.category.directoryPath, 'category.md'), body)
    const original = (await f.owner.call('topic.category.ls', {})).categories.find(category => category.categoryId === CATEGORY)!
    const result = await f.owner.call('topic.category.rename', { categoryId: CATEGORY, title, expectedRevision: original.revision! })
    expect(result.category).toMatchObject({ title, spaceId: first.category.spaceId, directoryPath: first.category.directoryPath })
    expect(await readFile(join(first.category.directoryPath, 'category.md'), 'utf8')).toBe('# ' + title + '\n\nKeep original context and references.\n')
  })
  it('keeps every binding on an ambiguous move and retries the same Topic only after restoring its original claim', async () => {
    const f = await fixture(), socketPath = join(f.root, 'control.sock')
    const server = new AgentMuxControlServer({ socketPath, spatialState: f.state, coreClients: () => [], topics: f.owner })
    servers.push(server); await server.start()
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
    try {
      const { topic } = await client.call('topic.create', { topicId: 'view:shared', title: 'Shared' })
      const { category } = await client.call('topic.category.create', { categoryId: CATEGORY, title: 'Additional' })
      const { category: target } = await client.call('topic.category.create', {
        categoryId: '22222222-2222-4222-8222-222222222222', title: 'Destination'
      })
      const { topicId, zoneId } = topic
      const confirmed = (await f.state.read())!, key = 'zone:' + zoneId
      const legacy = structuredClone(confirmed.graph)
      delete (legacy.resources[key] as Record<string, unknown>).ownerSpaceId
      legacy.bindings.push({ spaceId: category.spaceId, zoneId })
      const before = await f.state.commit({ expectedRevision: confirmed.revision, graph: legacy })
      const binding = { kind: 'zone-space' as const, spaceId: category.spaceId, zoneId }
      const bytes = await readFile(join(topic.directoryPath, 'topic.md'))
      expect((await client.call('project.ls', {})).topics).toMatchObject([{ topicId, zoneId, ownerSpaceId: null,
        spaceIds: [topic.ownerSpaceId, category.spaceId] }])
      const move = { topicId, categoryId: target.categoryId, expectedRevision: before.revision }
      const code = 'PROJECT_TOPIC_OWNER_UNKNOWN'
      await expect(client.call('topic.move', move)).rejects.toMatchObject({ code })
      const cli = await runCompiledObjectCli(['topic', 'move', '--topic', topicId, '--category', category.categoryId,
        '--revision', String(before.revision)], objectCliEnvironment(f.root))
      expect(cli.code).toBe(1)
      expect(JSON.parse(cli.stderr)).toMatchObject({ error: { code } })
      expect(await f.state.read()).toEqual(before)
      expect(await readFile(join(topic.directoryPath, 'topic.md'))).toEqual(bytes)
      await client.call('space.unbind', { operationId: 'remove-reference', binding })
      const detached = (await new AgentMuxSpatialStateStore(f.state.path).read())!
      expect(detached.graph.resources[key]).toEqual({ ...legacy.resources[key] as object, ownerSpaceId: null })
      expect((await client.call('topic.inspect', { topicId })).topic).toMatchObject({
        ownerSpaceId: null, categorySpaceIds: topic.categorySpaceIds, spatialRevision: detached.revision })
      await expect(client.call('topic.move', { ...move, expectedRevision: detached.revision })).rejects.toMatchObject({ code })
      const repair = structuredClone(detached.graph)
      repair.resources[key] = confirmed.graph.resources[key]!
      await expect(client.call('space.commit', { graph: repair, expectedRevision: detached.revision }))
        .rejects.toMatchObject({ code: 'PROJECT_TOPIC_AUTHORITY_CONFLICT' })
      expect(await f.state.read()).toEqual(detached)
      await f.state.commit({ graph: repair, expectedRevision: detached.revision })
      const original = (await client.call('topic.inspect', { topicId })).topic!
      expect(original.categorySpaceIds).toEqual(topic.categorySpaceIds)
      expect(original.ownerSpaceId).toBe(topic.ownerSpaceId)
      await expect(client.call('topic.move', move)).rejects.toMatchObject({ code: 'SPATIAL_STATE_CONFLICT' })
      const moved = await client.call('topic.move', { ...move, expectedRevision: original.spatialRevision })
      expect(moved.topic).toMatchObject({ topicId, zoneId, categorySpaceIds: [target.spaceId] })
      expect((await client.call('project.ls', {})).topics).toMatchObject([{ topicId, zoneId, ownerSpaceId: target.spaceId }])
      expect(await readFile(join(topic.directoryPath, 'topic.md'))).toEqual(bytes)
    } finally { await client.dispose() }
  })
  it('keeps a unique legacy owner when a user adds a display and only transfers on the explicit move', async () => {
    const f = await projectFixture()
    try {
      const { topic } = await f.client.call('topic.create', { topicId: mintObjectId(), title: 'Shared' })
      const { category } = await f.client.call('topic.category.create', { categoryId: CATEGORY, title: 'Display' })
      const { graph, revision } = (await f.state.read())!
      delete (graph.resources['zone:' + topic.zoneId] as Record<string, unknown>).ownerSpaceId
      await f.state.commit({ expectedRevision: revision, graph })
      const { zoneId, topicId } = topic
      await f.client.call('space.bind', { binding: { kind: 'zone-space', zoneId, spaceId: category.spaceId } })
      const shared = (await f.client.call('topic.inspect', { topicId })).topic!
      expect(shared).toMatchObject({ zoneId, ownerSpaceId: topic.ownerSpaceId, projectSpaceIds: [topic.ownerSpaceId, category.spaceId] })
      expect((await f.client.call('project.ls', { spaceId: category.spaceId })).projects[0]!.ownedTopicZoneIds).toEqual([])
      const moved = await f.client.call('topic.move', { topicId, targetSpaceId: category.spaceId, expectedRevision: shared.spatialRevision })
      expect(moved.topic).toMatchObject({ topicId, zoneId, ownerSpaceId: category.spaceId, projectSpaceIds: [category.spaceId] })
    } finally { await f.client.dispose() }
  })
  it('creates a Topic in Inbox, discovers only ordinary Topics and moves its original Zone', async () => {
    const f = await fixture()
    await f.scratch.ensureMote(f.workspace, 'view:actual-mote')
    const created = await f.owner.call('topic.create', { topicId: 'view:knowledge', title: '人才心得' })
    const category = (await f.owner.call('topic.category.ls', {})).categories.find(category => category.categoryId === UNCLASSIFIED_TOPIC_CATEGORY_ID)!
    expect(category.title).toBe('Inbox')
    expect(created.topic.categorySpaceIds).toEqual([category.spaceId])
    const target = await f.owner.call('topic.category.create', { categoryId: CATEGORY, title: '工作' })
    const before = await f.owner.call('topic.inspect', { topicId: created.topic.topicId })
    const graph = (await f.state.read())!.graph
    graph.tabs.push({ tabId: 'original-chat', zoneId: created.topic.zoneId, workspaceId: SCRATCH_WORKSPACE_ID, name: null, regionIds: ['original-thread'] })
    graph.regions.push({ regionId: 'original-thread', tabId: 'original-chat', kind: 'agent', agentSessionId: 'healthy-session', runId: 'healthy-run', execution: { hostId: 'local', cwd: created.topic.directoryPath } })
    await f.state.commit({ expectedRevision: before.topic!.spatialRevision, graph })
    const current = await f.owner.call('topic.inspect', { topicId: created.topic.topicId })
    const moved = await f.owner.call('topic.move', { topicId: created.topic.topicId, categoryId: CATEGORY, expectedRevision: current.topic!.spatialRevision })
    expect(moved.topic).toMatchObject({ topicId: created.topic.topicId, zoneId: created.topic.zoneId, directoryPath: created.topic.directoryPath, categorySpaceIds: [target.category.spaceId], chatIds: ['original-chat'] })
    expect(moved.previousCategorySpaceIds).toEqual([category.spaceId])
    const repeated = await f.owner.call('topic.create', { topicId: created.topic.topicId, title: 'ignored duplicate', categoryId: UNCLASSIFIED_TOPIC_CATEGORY_ID })
    expect(repeated.topic.categorySpaceIds).toEqual([target.category.spaceId])
    expect(repeated.topic.title).toBe('人才心得')
    expect((await f.state.read())!.graph.regions).toEqual(graph.regions)
    expect((await f.owner.call('topic.ls', {})).topics.map(topic => topic.topicId)).toEqual(['view:knowledge'])
    expect((await f.owner.call('topic.ls', { categoryId: UNCLASSIFIED_TOPIC_CATEGORY_ID })).topics).toEqual([])
    expect((await f.owner.call('topic.ls', { categoryId: CATEGORY })).topics).toHaveLength(1)
    await expect(f.owner.call('topic.create', { topicId: 'view:actual-mote', title: 'wrong target' })).rejects.toMatchObject({ code: 'TOPIC_TARGET_IS_MOTE' })
    await expect(f.owner.call('topic.move', { topicId: created.topic.topicId, categoryId: CATEGORY, expectedRevision: current.topic!.spatialRevision })).rejects.toMatchObject({ code: 'SPATIAL_STATE_CONFLICT' })
    expect(await readFile(join(created.topic.directoryPath, 'topic.md'), 'utf8')).toContain('# 人才心得')
  })
  it('retains readable categories beside unavailable or symlinked metadata without following another directory', async () => {
    const f = await fixture()
    await f.owner.call('topic.category.create', { categoryId: CATEGORY, title: 'Readable' })
    const id = '22222222-2222-4222-8222-222222222222', directory = join(scratchTopicStorageRoots(f.workspace.path).topics, 'category--' + id)
    const outside = join(f.root, 'outside'); await mkdir(outside); await writeFile(join(outside, 'category.md'), '# Outside\n')
    await symlink(outside, directory)
    const result = await f.owner.call('topic.category.ls', {})
    expect(result.categories).toHaveLength(2)
    expect(result.categories.find(category => category.categoryId === CATEGORY)?.title).toBe('Readable')
    expect(result.categories.find(category => category.categoryId === id)?.readError).toContain('regular directory')
    expect(result.unavailable).toHaveLength(1)
    await expect(f.owner.call('topic.category.rename', { categoryId: id, title: 'Changed', expectedRevision: 'sha256:' + 'a'.repeat(64) })).rejects.toThrow()
    expect(await readFile(join(outside, 'category.md'), 'utf8')).toBe('# Outside\n')
  })
  it('uses the real public service and compiled CLI against the same durable content owner', async () => {
    const f = await fixture(), socketPath = join(f.root, 'rpc.sock')
    const server = new AgentMuxControlServer({ socketPath, spatialState: f.state, coreClients: () => [], topics: f.owner })
    servers.push(server); await server.start()
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
    try {
      const env = objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + socketPath })
      const categoryCli = await runCompiledObjectCli(['topic', 'category', 'create', '--category', CATEGORY, '--title', '工作'], env)
      expect(categoryCli.code, categoryCli.stderr).toBe(0)
      const viaSdk = { category: (await client.call('topic.category.ls', {})).categories.find(category => category.categoryId === CATEGORY)! }
      const created = await runCompiledObjectCli(['topic', 'create', '--topic', 'view:cli-topic', '--title', 'CLI knowledge', '--category', CATEGORY], env)
      expect(created.code, created.stderr).toBe(0)
      expect(JSON.parse(created.stdout)).toMatchObject({ ok: true, operation: 'topic.create', result: { topic: { topicId: 'view:cli-topic', categorySpaceIds: [viaSdk.category.spaceId] }, diskDurability: 'confirmed' } })
      const inspected = await runCompiledObjectCli(['topic', 'inspect', '--topic', 'view:cli-topic'], env)
      expect(inspected.code, inspected.stderr).toBe(0)
      const topic = JSON.parse(inspected.stdout).result.topic
      const actual = await f.owner.call('topic.inspect', { topicId: 'view:cli-topic' })
      expect(topic).toEqual(actual.topic)
      const categories = await runCompiledObjectCli(['topic', 'category', 'ls'], env)
      expect(categories.code, categories.stderr).toBe(0)
      expect(JSON.parse(categories.stdout).result.categories).toEqual((await f.owner.call('topic.category.ls', {})).categories)
      const stale = await runCompiledObjectCli(['topic', 'move', '--topic', 'view:cli-topic', '--category', CATEGORY, '--revision', '0'], env)
      expect(stale.code).toBe(1); expect(JSON.parse(stale.stderr)).toMatchObject({ error: { code: 'SPATIAL_STATE_CONFLICT' } })
      const forgedCaller = new AgentMuxRpcService({ coreClients: () => [], topics: f.owner })
      await expect(forgedCaller.call('topic.create', { topicId: 'view:forged', title: 'Unauthorized' }, { caller: { agentSessionId: 'unverified-session', capability: 'unverified-capability' } })).rejects.toThrow()
      expect(await f.scratch.read(f.workspace, 'view:forged')).toBeNull()
      const missingPort = new AgentMuxRpcService({ coreClients: () => [] })
      await expect(missingPort.call('topic.category.ls', {})).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
    } finally { await client.dispose() }
  })
})

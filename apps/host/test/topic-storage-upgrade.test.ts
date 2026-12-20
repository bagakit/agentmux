import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { AgentMuxControlServer, AgentMuxSpatialStateStore, connectAgentMuxRpc, mintObjectId } from '@agentmux/core'
import { directoryIdentity, homeZoneId } from '@agentmux/core/space-identity'
import { createWorkbenchViewLayout, createWorkspaceLayout } from '@agentmux/core/spatial-layout'
import { createHostContent } from '../src/content-owner.js'
import { SCRATCH_TOPIC_WIKI_PATH, SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName } from '../src/mote-topic-model.js'
import { directoryVolumeUuid } from '../src/mote-directory-identity.mjs'
import { OrdinaryWorkspaceFiles } from '../src/ordinary-files.js'
import { upgradeTopicStorage } from '../src/topic-storage-upgrade.js'

async function tree(root: string) {
  const paths = (await readdir(root, { recursive: true })).sort()
  return Promise.all(paths.map(async path => {
    const file = join(root, path), info = await stat(file)
    return { path, inode: info.ino, bytes: info.isFile() ? await readFile(file) : null }
  }))
}

async function fixture(standalone = false) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'topic-upgrade-')))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'content')
  const workspaceId = SCRATCH_WORKSPACE_ID, hostId = 'local'
  const workspace = { id: workspaceId, path: join(root, 'scratch'), hostId, name: 'Topics', kind: 'folder' as const }
  const configurationPath = join(base, 'config.json')
  await mkdir(workspace.path, { recursive: true })
  await writeFile(configurationPath, JSON.stringify({ hosts: [{ id: hostId, kind: 'local', label: 'Local' }], workspaces: [workspace] }))
  const state = new AgentMuxSpatialStateStore(join(base, 'spatial.json'))
  const files = new OrdinaryWorkspaceFiles({ helperPath: resolve('apps/host/resources/bin/agentmux-workspace-move') })
  const content = createHostContent({ configurationPath, spatial: state, files })
  onTestFinished(() => content.topicStorage.close())
  const server = new AgentMuxControlServer({ socketPath: join(base, 'owner.sock'), coreClients: () => [], spatialState: state, topics: content.topics! })
  await server.start()
  onTestFinished(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  onTestFinished(() => rpc.dispose())
  async function project(title: string) {
    const { category } = await rpc.call('topic.category.create', { categoryId: mintObjectId(), title })
    return { ...category, index: join(category.directoryPath, '.amux', 'topics', 'README.md') }
  }
  const source = await project('Reading'), destination = await project('Writing')

  // The original Home predates explicit ownership and can outlive its standalone Space.
  const topicId = 'view:original', home = join(workspace.path, scratchTopicDirectoryName(topicId))
  for (const path of ['.agents', '.agentmux', 'refs', 'outcome']) await mkdir(join(home, path), { recursive: true })
  await writeFile(join(home, 'topic.md'), '# Research\n\nOriginal overview\n')
  await writeFile(join(home, SCRATCH_TOPIC_WIKI_PATH), '# Original wiki\n')
  await writeFile(join(home, 'refs/paper.md'), 'Evidence')
  await writeFile(join(home, 'outcome/result.md'), 'Decision')
  const spaceId = directoryIdentity(hostId, home), zoneId = homeZoneId(spaceId)
  const { revision, graph } = (await state.read())!
  graph.zones.push({ zoneId, kind: 'home', workspaceId, hostId, directoryPath: home, branch: null })
  graph.resources['zone:' + zoneId] = { contentKind: 'topic', topicId, spaceId, workspaceId }
  if (standalone) graph.spaces.push({ spaceId, topicId, kind: 'topic', name: 'Research', hostId, directoryPath: home, projectId: null })
  graph.bindings.push({ zoneId, spaceId: standalone ? spaceId : source.spaceId })
  graph.tabs.push({ tabId: 'discussion', zoneId, workspaceId, name: 'Discussion', regionIds: ['thread'] })
  graph.regions.push({ regionId: 'thread', tabId: 'discussion', kind: 'agent', agentSessionId: 'session', runId: 'run',
    execution: { hostId, cwd: home } })
  graph.layouts[workspaceId] = createWorkspaceLayout('work', ['discussion'])
  graph.tabLayouts.discussion = createWorkbenchViewLayout('thread')
  graph.resources['tab:discussion'] = { draft: 'Unsent draft' }
  await state.commit({ expectedRevision: revision, graph })
  const upgrade = (execute: boolean) => upgradeTopicStorage({ state: new AgentMuxSpatialStateStore(state.path), workspace, execute, files })
  return { root, workspace, state, rpc, source, destination, home, topicId, zoneId, upgrade, storage: content.topicStorage }
}

async function links(index: string) {
  const markdown = await readFile(index, 'utf8')
  return [...markdown.matchAll(/\]\(([^)]+)\)/gu)].map(([, href]) => {
    expect(isAbsolute(href!)).toBe(false)
    return resolve(dirname(index), decodeURIComponent(href!))
  }).sort()
}

it.runIf(process.platform === 'darwin')('rejects a directory replaced between stat and the native volume observation', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'promotion-mount-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'original')
  await mkdir(path)
  const before = await stat(path, { bigint: true })
  await rename(path, join(root, 'retained'))
  await mkdir(path)
  await expect(directoryVolumeUuid(path, before)).rejects.toMatchObject({ code: 'DIRECTORY_IDENTITY_INVALID' })
})

it.runIf(process.platform === 'darwin')('rechecks a promotion across mount numbers without adopting another directory or volume', async () => {
  const { rpc, destination } = await fixture()
  const topicId = mintObjectId(), operationId = mintObjectId()
  await rpc.call('topic.create', { topicId, title: 'Continuity', categoryId: destination.categoryId })
  const { promotion } = await rpc.call('topic.promote.apply', { topicId, operationId })
  expect(promotion.state).toBe('complete')
  const path = join(promotion.topic!.directoryPath, '.agentmux/topic-promotion.json')
  const saved = JSON.parse(await readFile(path, 'utf8'))
  const inspect = async (record: object) => {
    const bytes = JSON.stringify(record) + '\n'
    await writeFile(path, bytes)
    const result = await rpc.call('topic.promote.inspect', { topicId, operationId })
    expect(await readFile(path, 'utf8')).toBe(bytes)
    return result.promotion
  }
  const mounted = { ...saved, device: String(BigInt(saved.device) + 1n) }
  expect(await inspect(mounted)).toMatchObject({ state: 'complete', operationId, moteSpaceId: promotion.moteSpaceId })
  const legacy = { ...saved, volumeUuid: undefined, birthtimeNs: undefined }
  expect(await inspect(legacy)).toMatchObject({ state: 'complete' })
  for (const record of [
    { ...legacy, device: mounted.device }, { ...mounted, inode: '1' }, { ...mounted, birthtimeNs: '1' },
    { ...saved, volumeUuid: '11111111-1111-4111-8111-111111111111' }, { ...mounted, volumeUuid: '11111111-1111-4111-8111-111111111111' }
  ]) {
    expect(await inspect(record)).toMatchObject({ state: 'partial', unavailable: [{ code: 'TOPIC_PROMOTION_IDENTITY_CONFLICT' }] })
  }
})

it('previews without writes, upgrades only the owner and links the original Home without copying its files', async () => {
  const { root, state, rpc, source, destination, home, topicId, zoneId, upgrade } = await fixture()
  const mote = { topicId: mintObjectId(), title: 'Collaborator', categoryId: destination.categoryId }
  await rpc.call('topic.create', mote)
  const { promotion } = await rpc.call('topic.promote.apply', { topicId: mote.topicId, operationId: mintObjectId() })
  expect(promotion.state).toBe('complete')
  const before = (await state.read())!, original = await tree(root)
  const preview = await upgrade(false)
  expect(preview).toMatchObject({ upgraded: [], pending: [topicId], issues: [] })
  expect(preview.indexes).toContainEqual({ categoryId: source.categoryId, status: 'planned' })
  expect(await tree(root)).toEqual(original)
  expect(await state.read()).toEqual(before)

  const result = await upgrade(true)
  expect(result).toMatchObject({ upgraded: [topicId], pending: [], issues: [] })
  expect(result.indexes).toContainEqual({ categoryId: source.categoryId, status: 'updated' })
  const after = (await new AgentMuxSpatialStateStore(state.path).read())!
  const key = 'zone:' + zoneId
  const expected = structuredClone(before.graph)
  expected.resources[key] = { ...expected.resources[key] as object, ownerSpaceId: source.spaceId }
  expect(after.graph).toEqual(expected)
  expect(after.revision).toBe(before.revision + 1)
  const index = await readFile(source.index, 'utf8')
  expect(index).toContain('<!-- amux-topic-index v1 ' + source.categoryId + ' sha256:')
  expect(index).toContain('[Research]')
  expect(index).not.toContain(root)
  expect(await links(source.index)).toEqual(['outcome', 'refs', 'topic.md'].map(path => join(home, path)))
  expect(await readdir(destination.directoryPath)).not.toContain('.amux')
  const upgraded = await tree(root)
  const generated = [source.index, dirname(source.index), dirname(dirname(source.index))].map(path => relative(root, path))
  expect(upgraded.filter(entry => !generated.includes(entry.path))).toEqual(original)
  expect(JSON.parse(await readFile(result.backupPath!, 'utf8'))).toEqual(before)
  const repeat = await upgrade(true)
  expect(repeat).toMatchObject({ upgraded: [], pending: [], issues: [] })
  expect(repeat.indexes).toContainEqual({ categoryId: source.categoryId, status: 'current' })
  expect(await tree(root)).toEqual(upgraded)
  expect(await state.read()).toEqual(after)
  expect(repeat.backupPath).toBeUndefined()
})

it('keeps a hand-edited index even when it still bears the generated header', async () => {
  const { source, upgrade } = await fixture()
  await upgrade(true)
  const edited = await readFile(source.index, 'utf8') + '\nMy notes\n'
  await writeFile(source.index, edited)
  const result = await upgrade(true)
  expect(result.issues).toEqual([{ topicId: source.categoryId, message: expect.any(String) }])
  expect(await readFile(source.index, 'utf8')).toBe(edited)
})

it('maintains original links on startup, creation, transfer and promotion, with no writes from reads', async () => {
  const { root, state, rpc, storage, source, destination, home, topicId, zoneId } = await fixture()
  const original = await tree(root)
  await rpc.call('topic.inspect', { topicId })
  await storage.idle()
  expect(await tree(root)).toEqual(original)
  storage.start()
  await storage.idle()
  expect((await state.read())!.graph.resources['zone:' + zoneId]).toMatchObject({ ownerSpaceId: source.spaceId })
  expect(await links(source.index)).toContain(join(home, 'topic.md'))

  const { topic } = await rpc.call('topic.create', { topicId: mintObjectId(), title: 'Other', categoryId: source.categoryId })
  await storage.idle()
  const other = join(topic.directoryPath, 'topic.md')
  expect(await links(source.index)).toContain(other)
  await rpc.call('topic.move', { topicId, categoryId: destination.categoryId, expectedRevision: (await state.read())!.revision })
  await storage.idle()
  const remaining = await links(source.index)
  expect(remaining).toContain(other)
  expect(remaining).not.toContain(join(home, 'topic.md'))
  expect(await links(destination.index)).toContain(join(home, 'topic.md'))

  const { promotion } = await rpc.call('topic.promote.apply', { topicId, operationId: mintObjectId() })
  await storage.idle()
  expect(promotion.state).toBe('complete')
  expect(await links(destination.index)).toEqual([])
  expect(await links(source.index)).toEqual(remaining)
})

it('defers standalone conversion until explicit approval, then indexes its original Home', async () => {
  const { root, rpc, home, topicId, state, storage } = await fixture(true)
  const before = await state.read(), files = await tree(root)
  storage.start()
  await storage.idle()
  const preview = await rpc.call('topic.migrate.preview', {})
  expect(preview).toMatchObject({ required: true, topics: [{ topicId }], unavailable: [] })
  expect(await tree(root)).toEqual(files)
  expect(await state.read()).toEqual(before)
  const result = await rpc.call('topic.migrate.apply', { expectedRevision: preview.spatialRevision })
  await storage.idle()
  expect(result.migratedTopicIds).toEqual([topicId])
  const index = join('.amux', 'topics', 'README.md')
  expect(await readdir(preview.category.directoryPath, { recursive: true })).toContain(index)
  expect(await links(join(preview.category.directoryPath, index))).toContain(join(home, 'topic.md'))
})

it('previews one spatial revision even if another owner commits a transfer during discovery', async () => {
  const { state, rpc, workspace, root, topicId, source, destination } = await fixture()
  const before = (await state.read())!, original = await tree(root)
  class PreviewReader extends AgentMuxSpatialStateStore {
    reads = 0
    override async read() {
      const snapshot = await super.read()
      if (++this.reads === 1)
        await rpc.call('topic.move', { topicId, categoryId: destination.categoryId, expectedRevision: snapshot!.revision })
      return snapshot
    }
  }
  const reader = new PreviewReader(state.path)
  const preview = await upgradeTopicStorage({ state: reader, workspace, execute: false })
  const transferred = (await state.read())!
  expect(transferred.revision).toBe(before.revision + 1)
  expect(preview).toMatchObject({ revision: before.revision, pending: [topicId], issues: [] })
  expect(preview.indexes).toContainEqual({ categoryId: source.categoryId, status: 'planned' })
  expect(preview.indexes).toContainEqual({ categoryId: destination.categoryId, status: 'empty' })
  expect(reader.reads).toBe(1)
  await expect(upgradeTopicStorage({ state, workspace, execute: true, expectedRevision: preview.revision }))
    .rejects.toMatchObject({ code: 'SPATIAL_STATE_CONFLICT' })
  expect(await state.read()).toEqual(transferred)
  expect(await tree(root)).toEqual(original)
  const retry = await upgradeTopicStorage({ state, workspace, execute: false })
  expect(retry).toMatchObject({ revision: transferred.revision, pending: [], issues: [] })
  expect(retry.indexes).toContainEqual({ categoryId: destination.categoryId, status: 'planned' })
})

it('rejects stale previews and never infers ownership from two managed memberships', async () => {
  const { root, upgrade, state, workspace, topicId, zoneId, destination } = await fixture()
  const preview = await upgrade(false)
  expect(preview.pending).toEqual([topicId])
  const { revision, graph } = (await state.read())!
  graph.bindings.push({ zoneId, spaceId: destination.spaceId })
  await state.commit({ expectedRevision: revision, graph })
  const before = await state.read(), files = await tree(root)
  await expect(upgradeTopicStorage({ state, workspace, execute: true, expectedRevision: preview.revision }))
    .rejects.toMatchObject({ code: 'SPATIAL_STATE_CONFLICT' })
  const result = await upgrade(true)
  expect(result).toMatchObject({ upgraded: [], pending: [], indexes: [] })
  expect(result.issues).toContainEqual({ topicId, message: expect.any(String) })
  expect(await tree(root)).toEqual(files)
  expect(await state.read()).toEqual(before)
})

it('retains links to an unavailable Home while updating an independent Project', async () => {
  const { rpc, source, home, topicId, destination, upgrade } = await fixture()
  await upgrade(true)
  const before = await tree(source.directoryPath)
  const { topic } = await rpc.call('topic.create', { topicId: mintObjectId(), title: 'Healthy', categoryId: destination.categoryId })
  const overview = join(home, 'topic.md')
  await rename(overview, overview + '.retained')
  const result = await upgrade(true)
  expect(result.issues).toContainEqual({ topicId, message: expect.any(String) })
  expect(await tree(source.directoryPath)).toEqual(before)
  expect(await links(destination.index)).toContain(join(topic.directoryPath, 'topic.md'))
  await rename(overview + '.retained', overview)
  expect((await upgrade(true)).issues).toEqual([])
  expect(await tree(source.directoryPath)).toEqual(before)
})

it('refreshes only the affected Project after a creation and never rebuilds an index on inspection', async () => {
  const { rpc, storage, source, destination, home, topicId, upgrade } = await fixture()
  storage.start()
  await storage.idle()
  const original = await tree(source.directoryPath)
  await writeFile(join(home, 'topic.md'), '# Revised\n')
  await rpc.call('topic.inspect', { topicId })
  await storage.idle()
  expect(await tree(source.directoryPath)).toEqual(original)
  const { topic } = await rpc.call('topic.create', { topicId: mintObjectId(), title: 'Other', categoryId: destination.categoryId })
  await storage.idle()
  expect(await links(destination.index)).toContain(join(topic.directoryPath, 'topic.md'))
  expect(await tree(source.directoryPath)).toEqual(original)
  expect((await upgrade(true)).issues).toEqual([])
  expect(await readFile(source.index, 'utf8')).toContain('[Revised]')
})

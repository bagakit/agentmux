import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { mintObjectId } from '@agentmux/core/object-id'
import { directoryIdentity, homeZoneId } from '@agentmux/core/space-identity'
import { createWorkbenchViewLayout, createWorkspaceLayout } from '@agentmux/core/spatial-layout'
import { INBOX_CATEGORY_ID, registerProjectDescription } from '@agentmux/core/spatial-graph'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { ScratchTopics } from '@agentmux/host/mote-resources'
import { OrdinaryWorkspaceFiles } from '@agentmux/host/ordinary-files'
import { TopicKnowledgeOwner } from '@agentmux/host/topic-knowledge'
import { TopicSpatialOwner } from '@agentmux/host/topic-spatial-owner'
import { SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName } from '@agentmux/host/mote-model'

test('a fresh process resumes a confirmed ownership commit without replacing original files or another project', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'topic-storage-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const state = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const graph = { spaces: [], zones: [], bindings: [], tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: {} }
  const path = join(root, 'scratch')
  await mkdir(path)
  const indexes = [], originals = []
  for (const topicId of ['launcher:original', mintObjectId()]) {
    const categoryId = mintObjectId(), hostId = 'local'
    const directoryPath = join(root, 'topics', 'category--' + categoryId)
    await mkdir(directoryPath, { recursive: true })
    await writeFile(join(directoryPath, 'category.md'), '# Ideas\n')
    const project = { directoryPath, categoryId, hostId, spaceId: directoryIdentity(hostId, directoryPath), title: 'Ideas', revision: null }
    registerProjectDescription(graph, project)
    const home = join(root, 'topics', scratchTopicDirectoryName(topicId))
    const spaceId = directoryIdentity(hostId, home), zoneId = homeZoneId(spaceId), workspaceId = SCRATCH_WORKSPACE_ID
    for (const folder of ['.agents', '.agentmux', 'refs', 'outcome']) await mkdir(join(home, folder), { recursive: true })
    const file = join(home, 'topic.md')
    await writeFile(file, '# Research\n')
    originals.push([file, (await stat(file)).ino])
    graph.zones.push({ zoneId, kind: 'home', workspaceId, hostId, directoryPath: home, branch: null })
    graph.bindings.push({ zoneId, spaceId: project.spaceId })
    graph.resources['zone:' + zoneId] = { contentKind: 'topic', topicId, workspaceId, spaceId }
    indexes.push(join(directoryPath, '.amux', 'topics', 'README.md'))
  }
  const { revision } = await state.commit({ graph, expectedRevision: 0 })
  const script = resolve(import.meta.dirname, '../scripts/upgrade-topic-storage.mjs')
  async function run(...args) {
    const { stdout } = await promisify(execFile)(process.execPath, [script, '--scratch-root', path, '--state', state.path, ...args])
    return JSON.parse(stdout)
  }
  const preview = await run()
  assert.equal(preview.revision, revision)
  assert.equal(preview.pending.length, 2)
  assert.equal(preview.indexes.filter(i => i.status === 'planned').length, 2)
  await assert.rejects(run('--execute'), { code: 2 })
  await assert.rejects(run('--execute', '--revision', String(revision - 1)), /SPATIAL_STATE_CONFLICT|changed after preview/u)
  assert.equal((await state.read()).revision, revision)
  const write = await run('--execute', '--revision', String(revision))
  assert.equal(write.upgraded.length, 2)
  assert.equal(write.revision, revision + 1)
  const first = await stat(indexes[0])
  const bytes = await readFile(indexes[1])
  await rm(indexes[1])
  const next = await run('--execute', '--revision', String(write.revision))
  assert.equal(next.revision, write.revision)
  assert.equal(next.upgraded.length, 0)
  assert.deepEqual(next.indexes.map(i => i.status).sort(), ['current', 'updated'])
  assert.deepEqual(await readFile(indexes[1]), bytes)
  assert.equal((await stat(indexes[0])).ino, first.ino)
  assert.equal((await readdir(join(root, 'backups'))).length, 1)
  for (const [file, inode] of originals) {
    assert.equal((await stat(file)).ino, inode)
    assert.equal(await readFile(file, 'utf8'), '# Research\n')
  }
})

async function inboxFixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'inbox-resume-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const state = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const path = join(root, 'scratch'), hostId = 'local', workspaceId = SCRATCH_WORKSPACE_ID
  const scratch = directoryIdentity(hostId, path), zoneId = mintObjectId(), tabId = mintObjectId(), regionId = mintObjectId()
  const folder = join(root, 'topics', 'category--' + INBOX_CATEGORY_ID), file = join(folder, 'category.md')
  const spaceId = directoryIdentity(hostId, folder)
  await mkdir(path)
  await mkdir(folder, { recursive: true })
  const before = '# 未分类\n'
  await writeFile(file, before)
  const graph = {
    spaces: [{ spaceId: scratch, name: 'Scratch', hostId, kind: 'container', projectId: null, directoryPath: path }],
    zones: [{ zoneId, kind: 'directory', hostId, workspaceId, directoryPath: path, branch: null }],
    bindings: [{ zoneId, spaceId: scratch }],
    tabs: [{ tabId, zoneId, workspaceId, name: 'Investigation', regionIds: [regionId] }],
    regions: [{ tabId, regionId, kind: 'agent', agentSessionId: mintObjectId(), runId: mintObjectId(),
      execution: { hostId, cwd: join(root, 'original') } }],
    layouts: { [workspaceId]: createWorkspaceLayout('original', [tabId]) }, tabLayouts: { [tabId]: createWorkbenchViewLayout(regionId) },
    resources: { ['zone:' + zoneId]: { spaceId: scratch, workspaceId, workspacePath: path },
      ['region:' + regionId]: { workspaceId, phase: 'attached' },
      ['tab:' + tabId]: { space: { spaceId: scratch, zoneId }, draft: 'Not sent' } }
  }
  registerProjectDescription(graph, { categoryId: INBOX_CATEGORY_ID, title: '未分类', spaceId, hostId, directoryPath: folder, revision: null })
  graph.spaces.find(s => s.spaceId === spaceId).name = '未分类'
  const original = await state.commit({ expectedRevision: 0, graph })
  return { root, state, path, hostId, workspaceId, zoneId, file, before, spaceId, original }
}

test('Desktop rechecks the saved Survey collection when a concurrent startup wins the spatial revision', async t => {
  const { state, path, hostId, workspaceId, zoneId, file, before, original } = await inboxFixture(t)
  const workspace = () => ({ id: workspaceId, hostId, path })
  const topics = new TopicKnowledgeOwner(new ScratchTopics(), new OrdinaryWorkspaceFiles(), workspace)
  const owner = new TopicSpatialOwner({ state, workspace, inbox: topics,
    topics: () => topics.listTopicSnapshots(), categories: () => topics.listCategories(),
    ensureDefaultCategory: () => topics.ensureDefaultCategoryContent() })
  topics.setSpatialPort(owner)
  let winner
  const deferred = await owner.upgradeInboxWorkfaces(async () => {
    if (winner) return new Set([zoneId])
    winner = await state.commit({ graph: original.graph, expectedRevision: original.revision })
    return new Set()
  })
  assert.deepEqual(deferred, { upgraded: [], pending: [], issues: [] })
  assert.deepEqual(await state.read(), winner)
  assert.equal(await readFile(file, 'utf8'), before)
  const confirmed = await owner.upgradeInboxWorkfaces(async () => new Set())
  assert.deepEqual(confirmed.inbox.zoneIds, [zoneId])
  assert.equal(confirmed.inbox.status, 'updated')
})

test('Inbox resumes an interrupted title update and attaches exact existing tabs without moving the Agent', async t => {
  const { root, state, path, zoneId, file, before, spaceId, original } = await inboxFixture(t)
  const script = resolve(import.meta.dirname, '../scripts/upgrade-topic-storage.mjs')
  const run = async (...args) => JSON.parse((await promisify(execFile)(process.execPath,
    [script, '--scratch-root', path, '--state', state.path, ...args])).stdout)
  assert.deepEqual((await run()).inbox.zoneIds, [])
  assert.deepEqual((await run('--survey-zone-ids', JSON.stringify([zoneId]))).inbox.zoneIds, [])
  const confirmed = (...args) => run('--survey-zone-ids', '[]', ...args)
  const preview = await confirmed()
  assert.deepEqual(preview.inbox, { status: 'planned', spaceId, zoneIds: [zoneId], create: false, rename: true })
  assert.equal(await readFile(file, 'utf8'), before)
  assert.deepEqual(await state.read(), original)
  const divergent = structuredClone(original.graph)
  divergent.spaces.find(s => s.spaceId === spaceId).name = 'Personal queue'
  const changed = await state.commit({ graph: divergent, expectedRevision: original.revision })
  await assert.rejects(confirmed('--execute', '--revision', String(changed.revision)), error => {
    const conflict = JSON.parse(error.stdout)
    assert.equal(conflict.issues.length, 1)
    assert.deepEqual(conflict.indexes, [])
    return true
  })
  assert.deepEqual(await state.read(), changed)
  assert.equal(await readFile(file, 'utf8'), before)
  const restoredName = await state.commit({ graph: original.graph, expectedRevision: changed.revision })
  // Prior process saved the file but terminated before committing the graph.
  await writeFile(file, '# Inbox\n')
  const inode = (await stat(file)).ino
  const apply = await confirmed('--execute', '--revision', String(restoredName.revision))
  assert.equal(apply.inbox.rename, false)
  assert.equal(apply.inbox.status, 'updated')
  assert.deepEqual(JSON.parse(await readFile(apply.backupPath, 'utf8')), restoredName)
  const restored = await new AgentMuxSpatialStateStore(state.path).read()
  assert.equal(restored.revision, restoredName.revision + 1)
  const expected = structuredClone(original.graph)
  const descriptor = restored.graph.resources['space:' + spaceId]
  assert.equal(descriptor.title, 'Inbox')
  assert.ok(descriptor.revision)
  registerProjectDescription(expected, descriptor)
  expected.bindings.push({ zoneId, spaceId })
  expected.resources['zone:' + zoneId].inboxMigrated = true
  assert.deepEqual(restored.graph, expected)
  const repeat = await confirmed('--execute', '--revision', String(restored.revision))
  assert.equal(repeat.inbox, undefined)
  assert.equal(repeat.revision, restored.revision)
  const unbound = await state.bind({ kind: 'zone-space', zoneId, spaceId }, true)
  assert.ok(!unbound.graph.bindings.some(binding => binding.spaceId === spaceId))
  const restart = await confirmed('--execute', '--revision', String(unbound.revision))
  assert.equal(restart.inbox, undefined)
  assert.deepEqual(await state.read(), unbound)
  assert.equal((await stat(file)).ino, inode)
  assert.equal((await readdir(join(root, 'backups'))).length, 1)
})

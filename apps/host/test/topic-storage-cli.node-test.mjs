import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { mintObjectId } from '@agentmux/core/object-id'
import { directoryIdentity, homeZoneId } from '@agentmux/core/space-identity'
import { registerProjectDescription } from '@agentmux/core/spatial-graph'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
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

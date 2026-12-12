import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { mintObjectId } from '@agentmux/core/object-id'
import { directoryIdentity } from '@agentmux/core/space-identity'
import { SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName, scratchTopicStorageRoots } from '../src/mote-topic-model.js'
import { OrdinaryWorkspaceFiles } from '../src/ordinary-files.js'
import { maintainTopicIndex } from '../src/topic-storage-index.js'

const helperPath = resolve('apps/host/resources/bin/agentmux-workspace-move')
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'topic-index-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const workspace = { id: SCRATCH_WORKSPACE_ID, path: join(root, 'scratch'), hostId: 'local' }
  const { topics } = scratchTopicStorageRoots(workspace.path)
  const categoryId = mintObjectId(), directoryPath = join(topics, 'category--' + categoryId)
  const category = { categoryId, directoryPath, hostId: workspace.hostId, spaceId: directoryIdentity(workspace.hostId, directoryPath),
    title: 'Research', revision: null }
  const legacy = { topicId: 'launcher:ideas', title: 'Ideas', directoryPath: join(workspace.path, scratchTopicDirectoryName('launcher:ideas')) }
  const topicId = mintObjectId()
  const home = { topicId, title: 'Results', directoryPath: join(topics, scratchTopicDirectoryName(topicId)) }
  await mkdir(directoryPath, { recursive: true })
  for (const entry of [legacy, home]) {
    await mkdir(entry.directoryPath, { recursive: true })
    await writeFile(join(entry.directoryPath, 'topic.md'), '# ' + entry.title + '\nPrivate material')
  }
  for (const child of ['refs', 'outcome']) await mkdir(join(home.directoryPath, child))
  const folder = join(directoryPath, '.amux/topics'), index = join(folder, 'README.md')
  const request = { workspace, category, entries: [home, legacy], execute: true,
    files: new OrdinaryWorkspaceFiles({ helperPath }), confirm: async () => {} }
  return { request, root, topics, folder, index, home, legacy, read: () => readFile(index, 'utf8') }
}

it('uses stable relative links to the original Home, omitting unavailable folders and retiring stale references', async () => {
  const { request, root, index, home, legacy, read } = await fixture()
  expect(await maintainTopicIndex({ ...request, entries: [] })).toBe('empty')
  expect(await maintainTopicIndex({ ...request, execute: false })).toBe('planned')
  expect(await readdir(request.category.directoryPath)).toEqual([])
  expect(await maintainTopicIndex(request)).toBe('updated')
  const original = await read(), info = await stat(index)
  expect(original).not.toContain(root)
  expect(original).not.toContain('Private material')
  expect(original).toContain('[Ideas](../../../../scratch/topic--launcher--ideas/topic.md)')
  expect(original).toContain('[Results](../../../topic--' + home.topicId + '/topic.md)')
  expect(original.match(/\[refs\/\]/gu)).toHaveLength(1)
  expect(original.match(/\[outcome\/\]/gu)).toHaveLength(1)
  expect(await maintainTopicIndex({ ...request, entries: [legacy, home] })).toBe('current')
  expect((await stat(index)).ino).toBe(info.ino)
  expect(await maintainTopicIndex({ ...request, execute: false, entries: [] })).toBe('planned')
  expect(await read()).toBe(original)
  expect(await maintainTopicIndex({ ...request, entries: [] })).toBe('updated')
  expect(await read()).not.toContain('topic.md')
  expect(await maintainTopicIndex({ ...request, entries: [] })).toBe('current')
})

it('keeps a hostile title on one row and escapes Markdown, HTML and nested links', async () => {
  const { request, read, legacy } = await fixture()
  const title = 'Ideas](elsewhere)\n- [More] <img> & *bold*'
  await maintainTopicIndex({ ...request, entries: [{ ...legacy, title }] })
  const rows = (await read()).split('\n').filter(line => line.startsWith('- '))
  expect(rows).toEqual([String.raw`- [Ideas\]\(elsewhere\) \- \[More\] \<img\> \& \*bold\*](../../../../scratch/topic--launcher--ideas/topic.md)`])
})

it('refuses a hand-written, edited, foreign or unknown-version index in both modes', async () => {
  const { request, index, read } = await fixture()
  await maintainTopicIndex(request)
  const original = await read()
  for (const manual of ['My notes', original + 'My edits', original.replace(request.category.categoryId, mintObjectId()),
    original.replace('v1 ', 'v2 ')]) {
    await writeFile(index, manual)
    for (const execute of [false, true]) {
      await expect(maintainTopicIndex({ ...request, execute, entries: [] })).rejects.toThrow(/kept/u)
      expect(await read()).toBe(manual)
    }
  }
})

it('rejects another project, another Home, duplicate IDs and missing overviews without creating an index', async () => {
  const { request, root, home, legacy } = await fixture()
  const { category } = request
  await expect(maintainTopicIndex({ ...request, category: { ...category, directoryPath: root } })).rejects.toThrow()
  for (const entries of [[{ ...home, directoryPath: legacy.directoryPath }], [home, home]]) {
    await expect(maintainTopicIndex({ ...request, entries })).rejects.toThrow()
  }
  await rm(join(home.directoryPath, 'topic.md'))
  await expect(maintainTopicIndex(request)).rejects.toThrow()
  expect(await readdir(category.directoryPath)).toEqual([])
})

it('rejects links throughout the managed path and original Home, even links to the expected files', async () => {
  const { request, home, folder, index, topics, read } = await fixture()
  await maintainTopicIndex(request)
  const contents = await read()
  for (const path of [index, folder, join(request.category.directoryPath, '.amux'), request.category.directoryPath,
    join(home.directoryPath, 'topic.md'), join(home.directoryPath, 'refs'), home.directoryPath, topics]) {
    const saved = path + '-original'
    await rename(path, saved)
    await symlink(saved, path)
    await expect(maintainTopicIndex({ ...request, entries: [home] })).rejects.toThrow()
    await rm(path)
    await rename(saved, path)
    expect(await read()).toBe(contents)
  }
})

it('preserves an edit or a competing new file at the original Files publication boundary', async () => {
  const { request, read } = await fixture()
  const files = new OrdinaryWorkspaceFiles({ helperPath, localWriteFault: 'occupy' })
  await expect(maintainTopicIndex({ ...request, files })).rejects.toThrow()
  expect(await read()).toBe('competing bytes')
  const next = await fixture()
  await maintainTopicIndex(next.request)
  const editing = new OrdinaryWorkspaceFiles({ helperPath, beforeWrite: () => writeFile(next.index, 'Edited by hand') })
  await expect(maintainTopicIndex({ ...next.request, entries: [], files: editing })).rejects.toThrow()
  expect(await next.read()).toBe('Edited by hand')
})

it('rechecks the same parent and owner before write, including when an empty replacement would accept creation', async () => {
  const { request, folder, root, index } = await fixture()
  await mkdir(folder, { recursive: true })
  const files = new OrdinaryWorkspaceFiles({ helperPath, beforeWrite: async () => {
    await rename(folder, join(root, 'saved'))
    await mkdir(folder)
  } })
  await expect(maintainTopicIndex({ ...request, files })).rejects.toThrow()
  expect(await readdir(folder)).toEqual([])
  expect(await readdir(join(root, 'saved'))).toEqual([])
  let owned = true
  const reassigned = new OrdinaryWorkspaceFiles({ helperPath, beforeWrite: async () => { owned = false } })
  await expect(maintainTopicIndex({ ...request, files: reassigned, confirm: async () => {
    if (!owned) throw new Error('Project changed')
  } })).rejects.toThrow()
  await expect(stat(index)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('checks a lost receipt without repeating the published write', async () => {
  const { request, index } = await fixture()
  const files = new OrdinaryWorkspaceFiles({ helperPath, localWriteFault: 'receipt' })
  await expect(maintainTopicIndex({ ...request, files })).rejects.toThrow(/unconfirmed/u)
  const info = await stat(index)
  expect(await maintainTopicIndex(request)).toBe('current')
  expect((await stat(index)).ino).toBe(info.ino)
})

it('distinguishes repeated titles and falls back to full IDs for matching suffixes', async () => {
  const { request, legacy, home, read } = await fixture()
  const entries = [legacy, { ...home, title: legacy.title }]
  await maintainTopicIndex({ ...request, entries })
  expect(await read()).toContain('[Ideas · ' + home.topicId.slice(-6) + ']')
  const ids = ['view:one-shared', 'session:two-shared']
  const same = ids.map(topicId => ({ ...legacy, topicId, directoryPath: join(request.workspace.path, scratchTopicDirectoryName(topicId)) }))
  for (const item of same) {
    await mkdir(item.directoryPath)
    await writeFile(join(item.directoryPath, 'topic.md'), '# Ideas')
  }
  await maintainTopicIndex({ ...request, entries: same })
  const content = await read()
  for (const id of ids) expect(content).toContain('[Ideas · ' + id.replace(/[:-]/gu, '\\$&') + ']')
})

it('does not read the graph again for previews or already current indexes', async () => {
  const { request } = await fixture()
  const check = { ...request, confirm: async () => { throw new Error('Unexpected write confirmation') } }
  expect(await maintainTopicIndex({ ...check, execute: false })).toBe('planned')
  await maintainTopicIndex(request)
  expect(await maintainTopicIndex(check)).toBe('current')
})

it('publishes no index if a parent is redirected while creating its child', async () => {
  const { request, root } = await fixture()
  const parent = join(request.category.directoryPath, '.amux'), other = join(root, 'other')
  await mkdir(parent)
  await mkdir(other)
  const files = new OrdinaryWorkspaceFiles({ helperPath, beforePathPublish: async () => {
    await rename(parent, join(root, 'retained'))
    await symlink(other, parent)
  } })
  await expect(maintainTopicIndex({ ...request, files })).rejects.toThrow()
  expect(await readdir(other)).toEqual([])
  expect(await readdir(join(root, 'retained'))).not.toContain('topics')
})

import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { mintObjectId } from '@agentmux/core/object-id'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { TopicSpatialOwner } from '../src/topic-spatial-owner.js'
import { INBOX_CATEGORY_ID } from '@agentmux/core/spatial-graph'
import { ScratchTopics } from '../src/mote-resources.js'
import { SCRATCH_WORKSPACE_ID, scratchTopicStorageRoots } from '../src/mote-topic-model.js'
import { OrdinaryWorkspaceFiles, revisionFor } from '../src/ordinary-files.js'
import { needsInboxTitleUpgrade, TopicKnowledgeOwner } from '../src/topic-knowledge.js'

const old = '# 未分类\n', current = '# Inbox\n'

async function fixture(content?: string, categoryId = INBOX_CATEGORY_ID) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'inbox-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const workspace = { id: SCRATCH_WORKSPACE_ID, hostId: 'local', path: join(root, 'scratch') }
  const owner = new TopicKnowledgeOwner(new ScratchTopics(), new OrdinaryWorkspaceFiles(), () => workspace)
  const { topics } = scratchTopicStorageRoots(workspace.path)
  const directory = join(topics, 'category--' + categoryId), file = join(directory, 'category.md')
  if (content !== undefined) {
    await mkdir(directory, { recursive: true })
    await writeFile(file, content)
  }
  const state = new AgentMuxSpatialStateStore(join(root, 'graph.json'))
  owner.setSpatialPort(new TopicSpatialOwner({ state, workspace: () => workspace, topics: () => owner.listTopicSnapshots(),
    categories: () => owner.listCategories(), ensureDefaultCategory: () => owner.ensureDefaultCategoryContent() }))
  return { owner, state, topics, directory, file, read: () => readFile(file, 'utf8') }
}

it('creates one Inbox at the original default address and preserves it on repeated creation', async () => {
  const { owner, directory, topics, file, read } = await fixture()
  const inbox = await owner.ensureDefaultCategoryContent()
  expect(inbox).toMatchObject({ categoryId: INBOX_CATEGORY_ID, directoryPath: directory, title: 'Inbox' })
  expect(await read()).toBe(current)
  const before = await stat(file)
  expect(await owner.ensureDefaultCategoryContent()).toEqual(inbox)
  expect((await stat(file)).ino).toBe(before.ino)
  expect(await readdir(topics)).toEqual(['category--' + INBOX_CATEGORY_ID])
})

it('projects a legacy title without writing, then updates only the exact original template once', async () => {
  const { owner, read, file } = await fixture(old)
  const [legacy] = (await owner.call('topic.category.ls', {})).categories
  expect(legacy).toMatchObject({ categoryId: INBOX_CATEGORY_ID, title: 'Inbox', revision: revisionFor(Buffer.from(old)) })
  expect(needsInboxTitleUpgrade(legacy!)).toBe(true)
  expect(await read()).toBe(old)
  const upgraded = await owner.upgradeInboxTitle(legacy!)
  expect(upgraded).toEqual({ ...legacy, revision: revisionFor(Buffer.from(current)) })
  expect(await read()).toBe(current)
  expect(needsInboxTitleUpgrade(upgraded)).toBe(false)
  const before = await stat(file)
  expect(await owner.upgradeInboxTitle(upgraded)).toEqual(upgraded)
  expect((await stat(file)).ino).toBe(before.ino)
})

it('does not acknowledge a rename that would recreate the old Inbox template', async () => {
  const { owner, read } = await fixture(current)
  await expect(owner.call('topic.category.rename', { categoryId: INBOX_CATEGORY_ID,
    expectedRevision: revisionFor(Buffer.from(current)), title: '未分类' }))
    .rejects.toMatchObject({ code: 'TOPIC_CATEGORY_INVALID' })
  expect(await read()).toBe(current)
})

it('leaves custom headings, additional content and a same-named independent Project untouched', async () => {
  for (const [bytes, id, title] of [['# Personal notes\n', INBOX_CATEGORY_ID, 'Personal notes'],
    [old + 'My notes', INBOX_CATEGORY_ID, 'Inbox'], [old, mintObjectId(), '未分类']] as const) {
    const { owner, read, file } = await fixture(bytes, id)
    const [category] = await owner.listCategories()
    expect(category!.title).toBe(title)
    expect(needsInboxTitleUpgrade(category!)).toBe(false)
    const before = await stat(file)
    expect(await owner.upgradeInboxTitle(category!)).toEqual(category)
    expect((await stat(file)).ino).toBe(before.ino)
    expect(await read()).toBe(bytes)
  }
})

it('preserves a concurrent edit and refuses a replaced directory or a different Project identity', async () => {
  const { owner, directory, file, read } = await fixture(old)
  const [original] = await owner.listCategories()
  await expect(owner.upgradeInboxTitle({ ...original!, spaceId: mintObjectId() })).rejects.toThrow()
  expect(await read()).toBe(old)
  await expect(owner.upgradeInboxTitle(original!, () => writeFile(file, '# New name\n')))
    .rejects.toMatchObject({ code: 'TOPIC_CONTENT_CONFLICT' })
  expect(await read()).toBe('# New name\n')
  await writeFile(file, old)
  const other = directory + '-another'
  await mkdir(other)
  await writeFile(join(other, 'category.md'), old)
  await expect(owner.upgradeInboxTitle(original!, async () => {
    await rename(directory, directory + '-saved')
    await symlink(other, directory)
  })).rejects.toThrow()
  expect(await read()).toBe(old)
  expect(await readFile(join(directory + '-saved', 'category.md'), 'utf8')).toBe(old)
})

it('distinguishes an absent Inbox from a damaged description without repairing it on discovery or default creation', async () => {
  const { owner, topics, directory } = await fixture()
  expect(await owner.readInbox()).toBeUndefined()
  await expect(stat(topics)).rejects.toMatchObject({ code: 'ENOENT' })
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'notes.md'), 'Keep')
  for (const load of [() => owner.readInbox(), () => owner.ensureDefaultCategoryContent()])
    await expect(load()).rejects.toMatchObject({ code: 'TOPIC_CATEGORY_INVALID' })
  expect(await readdir(directory)).toEqual(['notes.md'])
})

it('protects the original directory and alias through explicit Inbox creation', async () => {
  const { directory, topics, owner, state } = await fixture()
  const create = (title: string) => owner.call('topic.category.create', { categoryId: INBOX_CATEGORY_ID, title })
  await expect(create('未分类')).rejects.toMatchObject({ code: 'TOPIC_CATEGORY_INVALID' })
  await expect(stat(topics)).rejects.toMatchObject({ code: 'ENOENT' })
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'notes.md'), 'Keep')
  await expect(create('Inbox')).rejects.toMatchObject({ code: 'TOPIC_CATEGORY_INVALID' })
  expect(await readdir(directory)).toEqual(['notes.md'])
  expect(await state.read()).toBeNull()
})

it.each(['default', 'project'])('preserves a custom Inbox and does not recreate missing content through the %s entry', async entry => {
  const { directory, file, owner, state, read } = await fixture()
  const { category } = await owner.call('topic.category.create', { categoryId: INBOX_CATEGORY_ID, title: 'Personal' })
  expect(category.title).toBe('Personal')
  const original = await state.read()
  const save = () => owner.call('topic.create', { topicId: mintObjectId(), title: 'Survey',
    ...(entry === 'project' ? { spaceId: category.spaceId } : {}) })
  await writeFile(file, old)
  await expect(save()).rejects.toMatchObject({ code: 'SPACE_RESOURCE_CHANGED' })
  expect(await read()).toBe(old)
  expect(await state.read()).toEqual(original)
  expect(await owner.listTopicSnapshots()).toEqual([])
  await rename(directory, directory + '-kept')
  await expect(save()).rejects.toMatchObject({ code: 'TOPIC_CATEGORY_UNAVAILABLE' })
  await expect(stat(directory)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await state.read()).toEqual(original)
  await rename(directory + '-kept', directory)
  await writeFile(file, '# Personal\n')
  await expect(save()).resolves.toMatchObject({ topic: { title: 'Survey' }, diskDurability: 'confirmed' })
})

it.each(['layout', 'project', 'file'])('rechecks the original project when a concurrent %s edit wins the write', async change => {
  const { owner, state, file } = await fixture(current)
  const { category } = await owner.call('topic.category.create', { categoryId: INBOX_CATEGORY_ID, title: 'Inbox' })
  const commit = state.commit.bind(state)
  const write = vi.spyOn(state, 'commit').mockImplementationOnce(async input => {
    const saved = (await state.read())!
    const graph = saved.graph
    graph.resources['other-work'] = 'retained'
    if (change === 'project') graph.spaces.find(s => s.spaceId === category.spaceId)!.name = 'Newer'
    if (change === 'file') await writeFile(file, '# Later edit\n')
    await commit({ graph, expectedRevision: saved.revision })
    return commit(input)
  })
  const rename = owner.call('topic.category.rename', { categoryId: INBOX_CATEGORY_ID, title: 'Reading', expectedRevision: category.revision! })
  if (change === 'layout') await expect(rename).resolves.toMatchObject({ category: { title: 'Reading' } })
  else await expect(rename).rejects.toMatchObject({ code: 'SPATIAL_STATE_CONFLICT' })
  const graph = (await state.read())!.graph
  expect(graph.resources['other-work']).toBe('retained')
  expect(graph.spaces.find(s => s.spaceId === category.spaceId)?.name).toBe(
    change === 'layout' ? 'Reading' : change === 'project' ? 'Newer' : 'Inbox')
  expect(write).toHaveBeenCalledTimes(change === 'layout' ? 2 : 1)
})

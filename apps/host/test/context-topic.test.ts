import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ContextSignal, UserContextChannel } from '@agentmux/core'
import { ContextMux } from '../src/context/amux/index.js'
import { ContextStore } from '../src/context/store.js'

const source = { adapterId: 'test', accountId: 'person', channelId: 'room' }
const settings = { source, enabled: true, retention: 'full' as const }
const person = { assertCurrent: async () => {} }
const threadId = 'opaque-native-topic'
const message = (id: string, data?: Partial<ContextSignal>): ContextSignal =>
  ({ id, at: 1000, kind: 'text', senderId: 'author', text: id, threadId, ...data })
const page = (cursor: string, more: boolean, ...events: ContextSignal[]) => ({ cursor, more, events })
const cleanup: Array<() => void> = []
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close() })

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'context-topic-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'context.sqlite')
  const collect = vi.fn<UserContextChannel['collect']>()
  const collectTopic = vi.fn<NonNullable<UserContextChannel['collectTopic']>>()
  const channel: UserContextChannel = {
    adapterId: source.adapterId, account: async () => source.accountId,
    capabilities: ['account', 'history', 'topic-history', 'range'], collect, collectTopic,
    openWindow: (_source, _cursor, range) => range ? 'dates' : 'ordinary'
  }
  const active = new Set<ContextMux>()
  cleanup.push(() => { for (const context of active) context.close() })
  function close(context: ContextMux) {
    active.delete(context)
    context.close()
  }
  function open(quota?: number, adapter = channel) {
    const context = new ContextMux({ path, channels: [adapter], profile: vi.fn(), authorize: async t => t.spaceId },
      new ContextStore(path, quota))
    active.add(context)
    return context
  }
  const owner = open()
  await owner.call('context.source', settings, person)
  const parentOnly: ContextSignal = { id: 'reply', parentId: 'root', at: 1000, senderId: 'a', kind: 'text', text: 'reply' }
  collect.mockResolvedValueOnce(page('live', false, message('one'), message('two'), parentOnly,
    message('gone', { deleted: true, text: '' })))
  const { revision } = await owner.call('context.collect', { source }, person)
  const request = { source, expectedRevision: revision, topic: { anchor: 1 } }
  return { owner, open, close, collect, collectTopic, channel, request }
}

it('imports only the explicitly selected topic and resumes it across anchors and restarts without moving an unfinished backfill', async () => {
  const f = await fixture()
  const range = { from: 900, to: 2000 }
  f.collect.mockResolvedValueOnce(page('dates-next', true)).mockRejectedValueOnce(Error('private detail'))
  await f.owner.call('context.collect', { source, range }, person)
  const failed = await f.owner.call('context.collect', { source }, person)
  expect(failed).toMatchObject({ more: true, issue: expect.any(String), range })
  const request = { ...f.request, expectedRevision: failed.revision }
  f.collectTopic.mockResolvedValueOnce(page('opaque-next', true, message('reply-a')))
    .mockRejectedValueOnce(Error('private topic cursor'))
    .mockResolvedValueOnce(page('done', false, message('reply-b')))
    .mockResolvedValueOnce(page('done', false, message('reply-b')))
  const first = await f.owner.call('context.collect', request, person)
  expect(first).toMatchObject({ revision: failed.revision, more: true, issue: failed.issue, range,
    topicPage: { anchor: 1, received: 1, written: 1, more: true } })
  expect(first).not.toHaveProperty('page')
  expect(JSON.stringify(first)).not.toContain('opaque-next')
  expect(f.collectTopic.mock.calls[0]?.slice(0, 3)).toEqual([source, { id: 'one', threadId }, null])
  f.close(f.owner)
  const owner = f.open()
  await expect(owner.call('context.collect', { ...request, topic: { anchor: 1, restart: true } }, person))
    .rejects.toThrow('Topic page unavailable')
  const last = await owner.call('context.collect', { ...request, topic: { anchor: 2 } }, person)
  expect(last).toMatchObject({ more: true, issue: failed.issue, range, revision: failed.revision,
    topicPage: { anchor: 2, received: 1, written: 1, more: false } })
  expect(f.collectTopic.mock.calls[2]?.slice(0, 3)).toEqual([source, { id: 'two', threadId }, 'opaque-next'])
  expect((await owner.call('context.collect', request, person)).topicPage?.written).toBe(0)
  expect(f.collectTopic.mock.calls.map(call => call[2])).toEqual([null, null, 'opaque-next', null])
  const local = await owner.call('context.history', { source, recent: true, order: 'sent', topicId: threadId }, person)
  expect(local.events.map(row => row.id)).toEqual(expect.arrayContaining(['reply-a', 'reply-b']))
  f.collect.mockResolvedValueOnce(page('date-end', false)).mockResolvedValueOnce(page('later', false))
  await owner.call('context.collect', { source }, person)
  await owner.call('context.collect', { source }, person)
  expect(f.collect.mock.calls.map(call => call[1])).toEqual(['ordinary', 'dates', 'dates-next', 'dates-next', 'live'])
})

it('requires an enabled full source, a local user, an exact current non-deleted topic anchor and connector support', async () => {
  const { owner, request, collectTopic, channel, open } = await fixture()
  const agent = { ...person, agent: { hostId: 'local', agentSessionId: 'agent' } }
  await expect(owner.call('context.collect', request, agent)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  for (const anchor of [3, 4, 999]) {
    await expect(owner.call('context.collect', { ...request, topic: { anchor } }, person)).rejects.toThrow()
  }
  const other = { ...source, channelId: 'unrelated' }
  const saved = await owner.call('context.source', { ...settings, source: other }, person)
  await expect(owner.call('context.collect', { ...request, source: other, expectedRevision: saved.revision }, person))
    .rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  const unsupported = open(undefined, { ...channel, capabilities: ['account', 'history'] })
  await expect(unsupported.call('context.collect', request, person)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  for (const policy of [{ ...settings, enabled: false }, { ...settings, retention: 'metadata' as const }]) {
    const { revision } = await owner.call('context.source', policy, person)
    await expect(owner.call('context.collect', { ...request, expectedRevision: revision }, person))
      .rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  }
  expect(collectTopic).not.toHaveBeenCalled()
})

it('rejects the whole page on a foreign topic or stuck cursor without touching the pending position', async () => {
  const { owner, request, collectTopic } = await fixture()
  collectTopic.mockResolvedValueOnce(page('pending', true))
    .mockResolvedValueOnce(page('foreign', false, message('incoming'), message('outside', { threadId: 'another' })))
    .mockResolvedValueOnce(page('pending', true, message('duplicate')))
    .mockResolvedValueOnce(page('done', false))
  await owner.call('context.collect', request, person)
  for (let i = 0; i < 2; i++) {
    await expect(owner.call('context.collect', request, person)).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  }
  await owner.call('context.collect', request, person)
  expect(collectTopic.mock.calls.map(call => call[2])).toEqual([null, 'pending', 'pending', 'pending'])
  expect((await owner.call('context.history', { source }, person)).events).toHaveLength(4)
})

it('keeps retractions but never advances the topic cursor or regular issue when quota denies a mixed page', async () => {
  const { owner, open, close, request, collectTopic } = await fixture()
  collectTopic.mockResolvedValueOnce(page('pending', true))
    .mockResolvedValueOnce(page('skipped', true, message('denied'), message('two', { text: '', deleted: true, updatedAt: 1100 })))
    .mockResolvedValueOnce(page('done', false, message('denied')))
  await owner.call('context.collect', request, person)
  close(owner)
  const limited = open(1)
  await expect(limited.call('context.collect', request, person)).rejects.toThrow('quota')
  const { events } = await limited.call('context.history', { source }, person)
  expect(events.find(row => row.id === 'two')?.deleted).toBe(true)
  expect(events.some(row => row.id === 'denied')).toBe(false)
  close(limited)
  const receipt = await open().call('context.collect', request, person)
  expect(receipt).toMatchObject({ revision: request.expectedRevision, issue: null, more: false, topicPage: { written: 1 } })
  expect(collectTopic.mock.calls.map(call => call[2])).toEqual([null, 'pending', 'pending'])
})

it.each(['before', 'after'])('rechecks authority %s the platform read and resumes only by an explicit new request', async phase => {
  const { owner, open, request, collectTopic } = await fixture()
  const sibling = open()
  collectTopic.mockResolvedValueOnce(page('kept', true))
  await owner.call('context.collect', request, person)
  let read = false
  collectTopic.mockImplementationOnce(async (_source, _anchor, _cursor, check) => {
    if (phase === 'after') { await check(); read = true }
    await sibling.call('context.source', { ...settings, enabled: false }, person)
    await sibling.call('context.source', settings, person)
    if (phase === 'before') { await check(); read = true }
    return page('lost', false, message('late'))
  })
  await expect(owner.call('context.collect', request, person)).rejects.toThrow()
  expect(read).toBe(phase === 'after')
  expect((await owner.call('context.history', { source }, person)).events).toHaveLength(4)
  const current = (await owner.call('context.sources', { source }, person)).sources[0]!
  expect(current.revision).not.toBe(request.expectedRevision)
  expect(collectTopic).toHaveBeenCalledTimes(2)
  collectTopic.mockResolvedValueOnce(page('done', false))
  await owner.call('context.collect', { ...request, expectedRevision: current.revision }, person)
  expect(collectTopic.mock.calls.at(-1)?.[2]).toBe('kept')
})

it('rejects an old page if another owner restarted with the same native token', async () => {
  const { owner, open, request, collectTopic } = await fixture()
  const sibling = open()
  collectTopic.mockResolvedValueOnce(page('token', true))
  await owner.call('context.collect', request, person)
  collectTopic.mockImplementationOnce(async (_source, _anchor, _cursor, check) => {
    await check()
    await sibling.call('context.collect', { ...request, topic: { anchor: 2, restart: true } }, person)
    return page('late', false, message('late'))
  }).mockResolvedValueOnce(page('token', true, message('restart')))
    .mockResolvedValueOnce(page('done', false))
  await expect(owner.call('context.collect', request, person)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  await owner.call('context.collect', request, person)
  expect(collectTopic.mock.calls.map(call => call[2])).toEqual([null, 'token', null, 'token'])
  const events = (await owner.call('context.history', { source }, person)).events.map(row => row.id)
  expect(events).toContain('restart')
  expect(events).not.toContain('late')
})

it('verifies the original anchor again on commit even when its topic has no pending cursor', async () => {
  const { owner, open, request, collectTopic } = await fixture()
  const sibling = open()
  collectTopic.mockImplementationOnce(async (_source, _anchor, _cursor, check) => {
    await check()
    await sibling.call('context.collect', { ...request, topic: { anchor: 2 } }, person)
    return page('late', false, message('late'))
  }).mockResolvedValueOnce(page('end', false, message('one', { text: '', deleted: true, updatedAt: 1100 })))
  await expect(owner.call('context.collect', request, person)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  const { events } = await owner.call('context.history', { source }, person)
  expect(events.find(row => row.id === 'one')?.deleted).toBe(true)
  expect(events.some(row => row.id === 'late')).toBe(false)
})

it.each(['done', 'pending'])('an overlapping first read cannot resurrect or release a newer page (%s)', async state => {
  const { owner, open, request, collectTopic } = await fixture()
  const sibling = open()
  collectTopic.mockImplementationOnce(async (_source, _anchor, _cursor, check) => {
    await check()
    await sibling.call('context.collect', request, person)
    if (state === 'done') await sibling.call('context.collect', request, person)
    return page('stale', true, message('late'))
  }).mockResolvedValueOnce(page('valid', true, message('first')))
    .mockResolvedValue(page('end', false, message('complete')))
  await expect(owner.call('context.collect', request, person)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  await owner.call('context.collect', request, person)
  expect(collectTopic.mock.calls.map(call => call[2])).toEqual(state === 'done' ? [null, null, 'valid', null] : [null, null, 'valid'])
  const { events } = await owner.call('context.history', { source }, person)
  expect(events.some(row => row.id === 'late')).toBe(false)
  expect(events.some(row => row.id === 'complete')).toBe(true)
})

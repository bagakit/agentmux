import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxError, type ContextSignal, type UserContextChannel } from '@agentmux/core'
import { afterEach, expect, it, vi } from 'vitest'
import { ContextStore } from '../src/context/store.js'
import { backfillMedia } from '../src/context/human/media-backfill.js'
import { MediaQuotaError, MediaStorageError } from '../src/context/human/media-files.js'
import { sourceKey } from '../src/context/human/sources.js'

const source = { adapterId: 'originals', channelId: 'chat', accountId: 'self' }
const other = { ...source, accountId: 'other' }
const cleanup = new Set<() => void>()
afterEach(() => {
  for (const action of cleanup) action()
  cleanup.clear()
})
function message(id: number, ...resources: string[]): ContextSignal {
  return {
    id: String(id), kind: 'post', senderId: 'person', at: 10_000 - id, text: 'archive',
    ...(resources.length && { resources })
  }
}

function fixture(events: ContextSignal[]) {
  const dir = mkdtempSync(join(tmpdir(), 'media-backfill-'))
  const store = new ContextStore(join(dir, 'context.sqlite'))
  cleanup.add(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const db = store.mediaDatabase!
  const files = store.mediaFiles!
  const stop = new AbortController()
  const failed = vi.fn()
  store.sources.configure({ source, retention: 'full', enabled: true })
  store.append(store.sources.access(source), null, { cursor: 'more', more: true, events })
  const read = vi.fn<NonNullable<UserContextChannel['streamResource']>>(async function* (_, event, id, current) {
    await current()
    yield Buffer.from(event.id)
    yield Buffer.from(id)
  })
  const channel: UserContextChannel = {
    adapterId: source.adapterId, collect: vi.fn(), account: vi.fn(), resource: vi.fn(),
    messageParts: event => event.resources?.map(resourceId => ({ kind: 'image', resourceId })),
    streamResource: read
  }
  const step = (after = 0, check = () => 4096) =>
    backfillMedia(store, db, channel, source, after, check, stop.signal, failed)
  return { store, db, files, read, channel, step, failed, stop }
}

it('bounds each scan and uses local order across both archives without moving collection cursors', async () => {
  const plain = Array.from({ length: 64 }, (_, i) => message(i + 1))
  const { store, db, files, read, channel, step, failed, stop } = fixture([
    ...plain, message(65, 'photo', 'movie', 'voice', 'file.png')
  ])
  store.sources.configure({ source: other, retention: 'full', enabled: true })
  store.append(store.sources.access(other), null, { cursor: 'other', more: false, events: [message(66, 'photo')] })
  db.prepare('INSERT INTO signals VALUES (?,?,?,?)').run(67, sourceKey(source), '67', JSON.stringify(message(67, 'photo')))
  const before = store.sources.checkpoint(source)
  channel.messageParts = vi.fn(() => [
    { kind: 'image' as const, resourceId: 'photo' }, { kind: 'image' as const, resourceId: 'photo' },
    { kind: 'file' as const, resourceId: 'file.png' }, { kind: 'audio' as const, resourceId: 'voice' },
    { kind: 'video' as const, resourceId: 'movie' }, { kind: 'image' as const, resourceId: 'forged' }
  ])
  expect(await step()).toBe(64)
  expect(channel.messageParts).not.toHaveBeenCalled()
  expect(await step(64)).toBe(65)
  expect(read.mock.calls.map(([,, id,,, budget]) => [id, budget])).toEqual([
    ['photo', { purpose: 'media-archive', maxBytes: 4096 }], ['movie', { purpose: 'media-archive', maxBytes: 4089 }]
  ])
  expect(await step(65)).toBe(67)
  expect(await step(67)).toBeNull()
  expect(files.usage(source)).toEqual({ count: 3, usedBytes: 21 })
  expect(files.usage(other).count).toBe(0)
  expect(await files.inline({ source, sequence: 65, resourceId: 'movie' }, stop.signal)).toEqual(Buffer.from('65movie'))
  expect(await step(64)).toBe(65)
  expect(read).toHaveBeenCalledTimes(3)
  expect(failed).not.toHaveBeenCalled()
  expect(channel.collect).not.toHaveBeenCalled()
  expect(channel.resource).not.toHaveBeenCalled()
  expect(store.sources.checkpoint(source)).toEqual(before)
})

it('continues after an undecodable message and missing originals, retrying only unsaved originals', async () => {
  const { files, read, channel, step, failed } = fixture([message(1, 'broken'), message(2, 'expired', 'empty', 'good')])
  const decode = channel.messageParts!
  channel.messageParts = event => {
    if (event.id === '1') throw new Error('invalid post')
    return decode(event)
  }
  read.mockImplementationOnce(async function* () { yield Buffer.from('partial'); throw new Error('gone') })
    .mockImplementationOnce(async function* () {})
  expect(await step()).toBe(2)
  expect(failed).toHaveBeenCalledTimes(3)
  expect(files.usage(source)).toEqual({ count: 1, usedBytes: 5 })
  expect(await step(1)).toBe(2)
  expect(files.usage(source).count).toBe(3)
  expect(read.mock.calls.map(args => args[2])).toEqual(['expired', 'empty', 'good', 'expired', 'empty'])
})

it('refuses policy changes, withdrawn versions and unauthorized sources without committing partial bytes', async () => {
  const { store, channel, step, read, failed, files } = fixture([message(1, 'photo')])
  channel.adapterId = 'wrong'
  await expect(step()).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(read).not.toHaveBeenCalled()
  channel.adapterId = source.adapterId
  read.mockImplementationOnce(async function* () {
    yield Buffer.from('first')
    store.sources.configure({ source, enabled: false, retention: 'full' })
    store.sources.configure({ source, enabled: true, retention: 'full' })
  })
  await expect(step()).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  read.mockImplementationOnce(async function* () {
    yield Buffer.from('second')
    store.append(store.sources.access(source), 'more', {
      cursor: 'next', more: false, events: [{ ...message(1), deleted: true, text: '' }]
    })
  })
  await expect(step()).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(await step()).toBe(2)
  expect(read).toHaveBeenCalledTimes(2)
  expect(failed).not.toHaveBeenCalled()
  expect(files.usage(source).count).toBe(0)
})

it('stops on quota, storage, access and cancellation and can retry from the same exact position', async () => {
  const { files, step, failed, read, stop } = fixture([message(1, 'photo', 'movie')])
  await expect(step(0, () => 6)).rejects.toBeInstanceOf(MediaQuotaError)
  expect(read).toHaveBeenCalledOnce()
  expect(files.usage(source)).toEqual({ count: 1, usedBytes: 6 })
  read.mockImplementationOnce(async function* () { throw new AgentMuxError('staging', 'CONTEXT_STAGING_QUOTA') })
  await expect(step()).rejects.toBeInstanceOf(MediaQuotaError)
  read.mockImplementationOnce(async function* () { throw new AgentMuxError('access', 'CONTROL_PERMISSION_DENIED') })
  await expect(step()).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  const blocked = vi.spyOn(files, 'save').mockRejectedValueOnce(new MediaStorageError())
  await expect(step()).rejects.toBeInstanceOf(MediaStorageError)
  blocked.mockRestore()
  let denied = false
  read.mockImplementationOnce(async function* (_, _event, _id, current) {
    denied = true
    await current()
    yield Buffer.from('late')
  })
  await expect(step(0, () => {
    if (denied) throw new Error('policy changed')
    return 4096
  })).rejects.toThrow('policy changed')
  read.mockImplementationOnce(async function* () { yield Buffer.from('partial'); stop.abort() })
  await expect(step()).rejects.toMatchObject({ name: 'AbortError' })
  expect(files.usage(source).count).toBe(1)
  expect(failed).not.toHaveBeenCalled()
})

it('never fetches retained metadata, and can still read a bounded older connector after raising quota', async () => {
  const { store, channel, step, files, failed } = fixture([{ ...message(1), text: '', retained: 'metadata' }, message(2, 'photo')])
  const resource = vi.fn(async () => Buffer.from('original'))
  delete channel.streamResource
  channel.resource = resource
  await expect(step(0, () => 3)).rejects.toBeInstanceOf(MediaQuotaError)
  expect(files.usage(source).count).toBe(0)
  expect(await step()).toBe(2)
  expect(files.usage(source)).toEqual({ count: 1, usedBytes: 8 })
  expect(resource).toHaveBeenCalledTimes(2)
  expect(failed).not.toHaveBeenCalled()
  store.sources.configure({ source, enabled: true, retention: 'metadata' })
  await expect(step()).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(resource).toHaveBeenCalledTimes(2)
})

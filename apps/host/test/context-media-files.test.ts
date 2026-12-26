import { expect, it, onTestFinished, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CONTEXT_RESOURCE_CHUNK_LIMIT, downloadContextResource, hashRecoveryFile, type UserContextChannel } from '@agentmux/core'
import { ContextMux } from '../src/context/amux/index.js'
import { createHostContextStorageRecoverySource } from '../src/context/storage-recovery.js'
import { ContextStore } from '../src/context/store.js'
import { MediaQuotaError, MediaStorageError } from '../src/context/human/media-files.js'

// Simulate a full volume without occupying the local user's working space.
const pressure = vi.hoisted(() => ({ low: false }))
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, statfs: (...args: Parameters<typeof fs.statfs>) =>
    pressure.low ? Promise.resolve({ bavail: 0n, bsize: 4096n }) : fs.statfs(...args) }
})

const source = { adapterId: 'private', accountId: 'fixture', channelId: 'saved' }
const image = { source, sequence: 1, resourceId: 'image' }
const video = { ...image, resourceId: 'video' }
const user = { assertCurrent: async () => {} }
const policy = { source, enabled: true, retention: 'full' } as const
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const remote = Buffer.from('remote')

async function* blocks(size: number, count = 1) {
  for (let i = 0; i < count; i++) yield Buffer.alloc(size, i)
}

async function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'context-originals-'))
  const path = join(home, 'user-context.sqlite'), folder = path + '.media'
  const event = { id: 'message', senderId: 'person', at: 123, kind: 'post' as const, text: 'caption', resources: ['image', 'video'] }
  const resource = vi.fn(async () => remote)
  const streamed = vi.fn()
  let withdrawn = false
  const channel: UserContextChannel = {
    adapterId: source.adapterId, account: async () => source.accountId,
    collect: async (_, cursor) => ({ cursor: (cursor ?? '') + 'x', more: false,
      events: [!cursor ? event : withdrawn ? { id: event.id, at: event.at, senderId: event.senderId, kind: event.kind,
        text: '', deleted: true } : { ...event, text: 'edited', edited: true, updatedAt: 125 }] }),
    messageParts: () => [{ kind: 'image', resourceId: 'image' }, { kind: 'video', resourceId: 'video' }],
    resource,
    async *streamResource() { streamed(); yield remote }
  }
  const owners = new Set<ContextMux>()
  function open() {
    const store = new ContextStore(path)
    const mux = new ContextMux({ path, channels: [channel], authorize: async () => 'fixture-mote', profile: vi.fn() }, store)
    owners.add(mux)
    return { store, mux, close: () => { owners.delete(mux); mux.close() } }
  }
  onTestFinished(() => {
    for (const owner of owners) owner.close()
    rmSync(home, { force: true, recursive: true })
  })
  const original = open()
  await original.mux.call('context.source', policy, user)
  await original.mux.call('context.collect', { source }, user)
  return { ...original, home, path, open, folder, resource, streamed, channel, event, withdraw: () => { withdrawn = true } }
}

it('reopens original media offline and streams more than 8 MiB through the same local-user checks', async () => {
  const f = await fixture()
  const files = f.store.mediaFiles!
  expect(files.usage(source)).toEqual({ count: 0, usedBytes: 0 })
  expect(existsSync(f.folder)).toBe(false)
  const current = () => {
    f.store.resourceEvent(image, f.store.sources.access(source).generation)
    return 10 * 1024 * 1024
  }
  await files.save(image, (async function* () { yield png })(), current, f.store.signal)
  const size = CONTEXT_RESOURCE_CHUNK_LIMIT
  await files.save(video, blocks(size, 36), current, f.store.signal)
  expect(files.usage(source)).toEqual({ count: 2, usedBytes: 36 * size + png.length })
  expect(readdirSync(f.folder)).toHaveLength(2)
  if (process.platform !== 'win32') {
    expect(statSync(f.folder).mode & 0o777).toBe(0o700)
    for (const file of readdirSync(f.folder)) expect(statSync(join(f.folder, file)).mode & 0o777).toBe(0o600)
  }
  f.close()
  const { mux, store } = f.open()
  expect((await mux.call('context.resource', image, user)).base64).toBe(png.toString('base64'))
  expect((await mux.call('context.resource', { ...image, purpose: 'preview' }, user)).mimeType).toBe('image/png')
  await expect(mux.call('context.resource', video, user)).rejects.toThrow('Use Save')
  let written = 0
  expect(await downloadContextResource(video, request => mux.call('context.resource', request, user), async block => {
    expect(block.every((value, i) => value === Math.floor((written + i) / size))).toBe(true)
    written += block.byteLength
  })).toBe(size * 36)
  await expect(mux.call('context.resource', image, { ...user, agent: { hostId: 'h', agentSessionId: 'a' } }))
    .rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await mux.call('context.source', { ...policy, enabled: false }, user)
  await expect(mux.call('context.resource', image, user)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(store.mediaFiles!.usage(source).count).toBe(2)
  await mux.call('context.source', policy, user)
  expect((await mux.call('context.resource', image, user)).base64).toBe(png.toString('base64'))
  expect(f.resource).not.toHaveBeenCalled()
  expect(f.streamed).not.toHaveBeenCalled()
})

it.each(['withdrawal', 'edit', 'metadata'])('invalidates the exact original on %s and unlinks the old bytes', async reason => {
  const f = await fixture()
  const files = f.store.mediaFiles!
  await files.save(video, blocks(100), () => 200, f.store.signal)
  expect(files.has(video)).toBe(true)
  if (reason === 'metadata') await f.mux.call('context.source', { ...policy, retention: 'metadata' }, user)
  else {
    if (reason === 'withdrawal') f.withdraw()
    await f.mux.call('context.collect', { source }, user)
  }
  expect(files.has(video)).toBe(false)
  expect(files.usage(source)).toEqual({ count: 0, usedBytes: 0 })
  await expect(f.mux.call('context.resource', video, user)).rejects.toThrow()
  expect(f.resource).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(readdirSync(f.folder)).toEqual([]))
})

it('rolls back partial files on quota changes, provider failure and cancellation, with no transaction held during I/O', async () => {
  const { store, folder } = await fixture()
  const files = store.mediaFiles!, db = store.mediaDatabase!
  const before = new Error('unconfirmed')
  function failed(abort?: AbortController) {
    return (async function* () {
      expect(db.isTransaction).toBe(false)
      yield Buffer.alloc(64)
      expect(db.isTransaction).toBe(false)
      if (abort) { abort.abort(); yield Buffer.alloc(64) }
      else throw before
    })()
  }
  await expect(files.save(video, blocks(64, 2), () => 100, store.signal)).rejects.toBeInstanceOf(MediaQuotaError)
  await expect(files.save(video, blocks(64), () => db.isTransaction ? 63 : 256, store.signal)).rejects.toBeInstanceOf(MediaQuotaError)
  await expect(files.save(video, failed(), () => 256, store.signal)).rejects.toBe(before)
  const abort = new AbortController()
  await expect(files.save(video, failed(abort), () => 256, abort.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(files.usage(source)).toEqual({ count: 0, usedBytes: 0 })
  expect(readdirSync(folder)).toEqual([])
  await files.save(video, blocks(100), () => 100, store.signal)
  expect(files.has(video)).toBe(true)
})

it('admits only one concurrent file at the exact quota across separate database connections', async () => {
  const f = await fixture()
  const second = f.open()
  const ready = Promise.withResolvers<void>()
  let opened = 0
  async function* stage() {
    if (++opened === 2) ready.resolve()
    await ready.promise
    yield Buffer.alloc(100)
  }
  const writes = await Promise.allSettled([
    f.store.mediaFiles!.save(image, stage(), () => 110, f.store.signal),
    second.store.mediaFiles!.save(video, stage(), () => 110, second.store.signal)
  ])
  expect(writes.filter(w => w.status === 'fulfilled')).toHaveLength(1)
  expect(writes.find(w => w.status === 'rejected')?.reason).toBeInstanceOf(MediaQuotaError)
  expect(f.store.mediaFiles!.usage(source)).toEqual({ count: 1, usedBytes: 100 })
  expect(readdirSync(f.folder)).toHaveLength(1)
})

it.each(['inline', 'stream'])('falls back once on same-size local corruption before emitting %s bytes', async kind => {
  const f = await fixture()
  const files = f.store.mediaFiles!
  await files.save(video, blocks(1024), () => 2000, f.store.signal)
  writeFileSync(join(f.folder, readdirSync(f.folder)[0]!), Buffer.alloc(1024, 42))
  if (kind === 'inline') {
    const item = await f.mux.call('context.resource', video, user)
    expect(Buffer.from(item.base64, 'base64')).toEqual(remote)
    expect(f.resource).toHaveBeenCalledOnce()
    expect(f.streamed).not.toHaveBeenCalled()
  } else {
    const parts: Uint8Array[] = []
    await downloadContextResource(video, request => f.mux.call('context.resource', request, user), async data => { parts.push(data) })
    expect(Buffer.concat(parts)).toEqual(remote)
    expect(f.streamed).toHaveBeenCalledOnce()
    expect(f.resource).not.toHaveBeenCalled()
  }
  expect(files.has(video)).toBe(false)
})

it.skipIf(process.platform === 'win32')('avoids a linked archive directory and leaves memory and explicitly budgeted stores disabled', async () => {
  const f = await fixture()
  const foreign = f.path + '.other'
  mkdirSync(foreign, { mode: 0o700 })
  symlinkSync(foreign, f.folder)
  await expect(f.store.mediaFiles!.save(video, blocks(64), () => 100, f.store.signal)).rejects.toBeInstanceOf(MediaStorageError)
  expect(readdirSync(foreign)).toEqual([])
  for (const store of [new ContextStore(':memory:'), new ContextStore(f.path + '.isolated', 8 * 1024 * 1024)]) {
    try { expect(store.mediaFiles).toBeUndefined() }
    finally { store.close() }
  }
})

it('leaves disk headroom, recovers missing counters and removes only expired, unpublished files on reopen', async () => {
  const f = await fixture()
  const files = f.store.mediaFiles!, db = f.store.mediaDatabase!
  const attempted = vi.fn(async function* () { yield Buffer.alloc(10) })
  pressure.low = true
  try {
    await expect(files.save(image, attempted(), () => 100, f.store.signal)).rejects.toBeInstanceOf(MediaQuotaError)
    expect(files.usage(source).usedBytes).toBe(0)
    expect(readdirSync(f.folder)).toEqual([])
  } finally { pressure.low = false }
  await files.save(image, blocks(10), () => 100, f.store.signal)
  const [saved] = readdirSync(f.folder)
  db.exec('DELETE FROM personal_media_usage')
  expect(files.usage(source)).toEqual({ count: 1, usedBytes: 10 })
  expect(db.prepare('SELECT count,usedBytes FROM personal_media_usage').get()).toMatchObject({ count: 1, usedBytes: 10 })
  const expired = 'a'.repeat(32), active = 'b'.repeat(32)
  const stage = db.prepare('INSERT INTO personal_media_gc VALUES (?,?)')
  stage.run(expired, Date.now() - 100)
  stage.run(active, Date.now() + 60_000)
  for (const name of [expired, active]) writeFileSync(join(f.folder, name), 'staged')
  f.close()
  const { store } = f.open()
  expect(store.mediaFiles!.usage(source)).toEqual({ count: 1, usedBytes: 10 })
  await vi.waitFor(() => expect(readdirSync(f.folder).sort()).toEqual([saved, active].sort()))
})

it.each(['off', 'no policy', 'changed', 'no files'])('retains only unchanged originals when the same private version joins a shared page (%s)', async state => {
  const f = await fixture()
  const files = f.store.mediaFiles!
  const target = { spaceId: 'mote', zoneId: 'home', expectedResource: { hostId: 'local', workspaceId: 'test', workspacePath: '/fixture' } }
  const ref = { subscriptionId: 'local-test' }
  if (state !== 'no files') {
    await files.save(image, blocks(16), () => 200, f.store.signal)
    await files.save(video, blocks(32), () => 200, f.store.signal)
  }
  if (state === 'off') {
    const update = { expectedRevision: 0, enabled: false, quotaBytes: 1024 * 1024 }
    expect(await f.mux.call('context.media-archive', { source, update }, user)).toMatchObject({ state: 'off', count: 2 })
  }
  await f.mux.call('context.subscribe', { ...ref, target, source, userId: 'local' }, user)
  f.channel.collect = async () => ({ cursor: 'shared', more: false, events: [
    { ...f.event, resources: ['image'], ...(state === 'changed' && { edited: true, updatedAt: 126 }) }
  ] })
  await f.mux.call('context.sync', ref, user)
  const { events: [promoted] } = await f.mux.call('context.events', ref, user)
  expect(promoted?.sequence).toBe(2)
  const next = { ...image, sequence: 2 }
  const retained = state === 'off' || state === 'no policy'
  expect(files.has(image)).toBe(false)
  expect(files.has(video)).toBe(false)
  expect(files.has(next)).toBe(retained)
  expect(files.usage(source)).toEqual(retained ? { count: 1, usedBytes: 16 } : { count: 0, usedBytes: 0 })
  if (state === 'no files') {
    expect(existsSync(f.folder)).toBe(false)
    expect(f.store.mediaDatabase!.prepare("SELECT 1 FROM sqlite_schema WHERE name='personal_media_files'").get()).toBeUndefined()
  } else await vi.waitFor(() => expect(readdirSync(f.folder)).toHaveLength(retained ? 1 : 0))
  f.close()
  const { mux } = f.open()
  await expect(mux.call('context.resource', image, user)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  const read = await mux.call('context.resource', next, user)
  expect(read.base64).toBe((retained ? Buffer.alloc(16) : remote).toString('base64'))
  expect(f.resource).toHaveBeenCalledTimes(retained ? 0 : 1)
})

it.each(['full', 'metadata'] as const)('keeps restored originals inaccessible until the user confirms %s retention', async retention => {
  const f = await fixture()
  await f.store.mediaFiles!.save(video, blocks(100), () => 200, f.store.signal)
  f.close()
  const recovery = createHostContextStorageRecoverySource(f.home)
  const capture = await recovery.capture(join(f.home, 'cut'))
  const member = capture.members.find(item => item.id === 'user-context.sqlite')!
  const { sha256 } = await hashRecoveryFile(member.file)
  // Only the isolated test database goes missing. Its original private files survive.
  rmSync(f.path)
  expect(await recovery.restoreMissing!({ ...member, sha256, operationId: 'restore-fixture' })).toBe('restored')
  const { mux, store } = f.open()
  expect(store.sources.info(source)).toMatchObject({ enabled: false, retention: 'metadata', issue: expect.stringContaining('confirmation') })
  await expect(mux.call('context.resource', video, user)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(store.mediaFiles!.usage(source)).toEqual({ count: 1, usedBytes: 100 })
  expect(f.resource).not.toHaveBeenCalled()
  await mux.call('context.source', { ...policy, retention }, user)
  if (retention === 'full') {
    expect((await mux.call('context.resource', video, user)).base64).toBe(Buffer.alloc(100).toString('base64'))
  } else {
    await expect(mux.call('context.resource', video, user)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
    await vi.waitFor(() => expect(readdirSync(f.folder)).toEqual([]))
  }
  expect(f.resource).not.toHaveBeenCalled()
})

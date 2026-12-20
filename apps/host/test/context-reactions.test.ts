import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { CONTEXT_REACTION_PAGE_BYTES, type ContextMessageReactions, type ContextSignal,
  type ContextSource, type UserContextChannel } from '@agentmux/core'
import { HumanContext } from '../src/context/human/index.js'
import { ContextStore } from '../src/context/store.js'
import { fixture, person, ref, source } from './helpers/context-heartbeat.js'

const page = { source, recent: true, bodies: true, rich: 'structured', reactions: true, order: 'sent' } as const
const settings = { source, enabled: true, retention: 'full' } as const
const base = (id: string, at = 1): ContextSignal => ({ id, at, text: 'visible message', kind: 'text', senderId: 'author' })
const group = (messageId: string, count = 1, name = 'private name'): ContextMessageReactions => ({
  messageId, reactions: [{ key: 'confirm', label: 'Confirmed', emoji: '👌', count, self: true, names: [name] }]
})

function adapter() {
  let number = 0
  const collect = vi.fn<UserContextChannel['collect']>(async (_source, _cursor, current) => {
    await current()
    return { cursor: String(++number), more: false, events: [] }
  })
  const collectTopic = vi.fn<NonNullable<UserContextChannel['collectTopic']>>(async (_source, _topic, _cursor, current) => {
    await current()
    return { cursor: String(++number), more: false, events: [] }
  })
  const batch = vi.fn<NonNullable<UserContextChannel['messageReactions']>>(async (_source, ids, current) => {
    await current()
    return ids.map(id => group(id))
  })
  const channel: UserContextChannel = { adapterId: source.adapterId,
    capabilities: ['account', 'history', 'topic-history', 'message-reactions'],
    account: async (_signal, id) => id ?? source.accountId, collect, collectTopic, messageReactions: batch }
  const next = (events: ContextSignal[], reactions?: ContextMessageReactions[]) =>
    collect.mockResolvedValueOnce({ cursor: String(++number), more: false, events, ...(reactions && { reactions }) })
  return { channel, collect, collectTopic, batch, next }
}

async function opened() {
  const api = adapter()
  const context = fixture(false, undefined, undefined, [api.channel])
  const collect = (selected: ContextSource = source) => context.host.owner.call('context.collect', { source: selected }, person)
  const read = (selected: ContextSource = source) => context.host.owner.call('context.history', { ...page, source: selected }, person)
  await context.host.owner.call('context.source', settings, person)
  return { ...api, context, collectPage: collect, read }
}

function inspect<T>(path: string, sql: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try { return db.prepare(sql).all() as T[] } finally { db.close() }
}

it('keeps a private current-version sidecar through shared promotion and restart, outside messages, search and grants', async () => {
  const { context, batch, next, collectPage, read } = await opened()
  const event = base('original')
  next([event])
  await collectPage()
  expect((await read()).reactions).toEqual([group(event.id)])
  await context.grant()
  next([event])
  await context.sync()
  context.reopen()
  const owner = context.host.owner
  const visible = await read()
  expect(visible.reactions).toEqual([group(event.id)])
  const { reactions: _, ...without } = page
  const plain = await owner.call('context.history', without, person)
  expect(plain.reactions).toBeUndefined()
  expect(visible.events).toEqual(plain.events)
  const shared = await owner.call('context.events', ref, person)
  expect(shared.events).toMatchObject([{ text: event.text }])
  expect(JSON.stringify(shared)).not.toContain('private name')
  expect((await owner.call('context.search', { sources: [source], text: 'private name' }, person)).items).toEqual([])
  const item = await owner.call('context.item', { source, sequence: visible.events[0]!.sequence }, person)
  expect(JSON.stringify(item)).not.toContain('private name')
  await expect(owner.call('context.history', page, { ...person, agent: { hostId: 'local', agentSessionId: 'reader' } }))
    .rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(batch).toHaveBeenCalledOnce()
  next([{ ...event, text: '', deleted: true, updatedAt: 2 }])
  await context.sync()
  expect((await read()).reactions).toBeUndefined()
  expect(inspect(context.path, 'SELECT * FROM personal_reactions')).toEqual([])
  expect(inspect(context.path, 'SELECT data FROM past_signals')).not.toContainEqual(expect.objectContaining({ data: expect.stringContaining('private name') }))
})

it('only submits saved original messages on this account, conditioning missing data and malformed replies on the old result', async () => {
  const { context, next, batch, collectPage, read } = await opened()
  const event = base('one', 5)
  next([event, { ...base('system'), senderId: 'system' }, { ...base('deleted'), deleted: true, text: '' },
    { ...base('metadata'), retained: 'metadata', text: '' }, { ...base('doc'), kind: 'document', text: '' }])
  await collectPage()
  expect(batch.mock.calls[0]?.slice(0, 2)).toEqual([source, ['one']])
  const second = { ...source, accountId: 'other' }
  await context.host.owner.call('context.source', { ...settings, source: second }, person)
  next([event])
  batch.mockResolvedValueOnce([group('one', 9, 'other person')])
  await collectPage(second)
  expect((await read(second)).reactions).toEqual([group('one', 9, 'other person')])
  batch.mockRejectedValueOnce(new Error('offline'))
  for (const response of [undefined, [], [group('one', 2), group('foreign')], [group('one'), group('one', 3)],
    [group('one', 0)], [group('one', 1, '\u202einvisible')]]) {
    if (response) batch.mockResolvedValueOnce(response)
    const result = await collectPage()
    expect(result.page).toMatchObject({ received: 0, written: 0 })
    expect(result.issue).toBeNull()
    expect(batch.mock.calls.at(-1)?.slice(0, 2)).toEqual([source, ['one']])
    expect((await read()).reactions).toEqual([group('one')])
  }
  batch.mockResolvedValueOnce([{ messageId: 'one', reactions: [] }])
  await collectPage()
  expect((await read()).reactions).toBeUndefined()
  expect((await read(second)).reactions).toEqual([group('one', 9, 'other person')])
})

it('does not contact the channel during local reading or supply a hidden account or stale version on reread', async () => {
  const { context, next, batch, collectPage, read, channel } = await opened()
  const event = base('m')
  const updated = { ...event, text: 'new version', edited: true as const, updatedAt: 2 }
  next([event])
  await collectPage()
  next([updated])
  batch.mockRejectedValueOnce(new Error('unknown'))
  await collectPage()
  next([event])
  await collectPage()
  expect(batch).toHaveBeenCalledTimes(2)
  expect((await read()).events[0]?.text).toBe('new version')
  expect((await read()).reactions).toBeUndefined()
  delete channel.messageReactions
  context.reopen()
  expect((await read()).events[0]?.text).toBe('new version')
  expect(batch).toHaveBeenCalledTimes(2)
})

it('gates both styles on a declared implementation and a manual full page, leaving old databases unchanged on read', async () => {
  const { context, next, batch, collectPage, read, collect, channel } = await opened()
  const item = base('one')
  Object.assign(channel, { capabilities: ['history'] })
  next([item], [group(item.id)])
  await collectPage()
  context.reopen()
  expect((await read()).reactions).toBeUndefined()
  expect(inspect(context.path, "SELECT name FROM sqlite_master WHERE name='personal_reactions'")).toEqual([])
  Object.assign(channel, { capabilities: ['history', 'message-reactions'] })
  delete channel.messageReactions
  next([item], [group(item.id)])
  await collectPage()
  channel.messageReactions = batch
  channel.inlineReactions = true
  await context.host.owner.call('context.source', { ...settings, retention: 'metadata' }, person)
  next([item], [group(item.id)])
  await collectPage()
  await context.host.owner.call('context.source', settings, person)
  const store = new ContextStore(context.path)
  try {
    const reader = new HumanContext({ channel: () => channel, profile: async () => undefined }, store)
    await expect(reader.personal({ source }, person, 'scheduled')).rejects.toThrow()
    await context.host.owner.call('context.source', { ...settings, continuous: true }, person)
    next([item], [group(item.id)])
    await reader.personal({ source }, person, 'scheduled')
  } finally { store.close() }
  await context.host.owner.call('context.source', { ...settings, continuous: false }, person)
  await context.grant()
  next([item], [group(item.id)])
  await context.sync()
  expect(collect.mock.calls.every(args => args[4]?.reactions === undefined)).toBe(true)
  expect((await read()).reactions).toBeUndefined()
  expect(batch).not.toHaveBeenCalled()
  expect(inspect(context.path, "SELECT name FROM sqlite_master WHERE name='personal_reactions'")).toEqual([])
})

it('accepts only the inline personal page, with explicit topic opt-in and no history fallback or batch lookup', async () => {
  const { context, next, batch, collectPage, read, collect, collectTopic, channel } = await opened()
  channel.inlineReactions = true
  const original = { ...base('anchor'), threadId: 'thread' }
  next([original, { ...base('system'), senderId: 'system' }], [group('system'), group(original.id)])
  await collectPage()
  expect(collect.mock.calls[0]?.[4]).toEqual({ automation: false, reactions: true })
  next([], [group('anchor', 3)])
  await collectPage()
  next([base('other')], [group('anchor', 2)])
  const saved = await collectPage()
  const before = await read()
  expect(before.reactions).toEqual([group('anchor')])
  const anchor = before.events.find(event => event.id === original.id)!.sequence
  collectTopic.mockResolvedValueOnce({ cursor: 'end', more: false, events: [{ ...base('reply'), threadId: 'thread' }], reactions: [group('reply')] })
  await context.host.owner.call('context.collect', { source, expectedRevision: saved.revision, topic: { anchor } }, person)
  expect(collectTopic.mock.calls[0]?.[5]).toEqual({ reactions: true })
  expect((await read()).reactions).toEqual([group('reply'), group('anchor')])
  expect(batch).not.toHaveBeenCalled()
})

it('prevents late receipts from replacing a newer empty topic observation', async () => {
  const { context, next, batch, collectPage, read } = await opened()
  const anchor = { ...base('anchor'), threadId: 'topic' }
  next([anchor, base('other'), { ...base('old-reply'), parentId: 'topic' }])
  const saved = await collectPage()
  const pending = Promise.withResolvers<ContextMessageReactions[]>()
  const called = Promise.withResolvers<void>()
  batch.mockImplementationOnce(async () => { called.resolve(); return pending.promise })
  const request = { source, expectedRevision: saved.revision, topic: { anchor: (await read()).events.find(item => item.id === anchor.id)!.sequence } }
  const older = context.host.owner.call('context.collect', request, person)
  await called.promise
  batch.mockResolvedValueOnce([{ messageId: 'anchor', reactions: [] }])
  await context.host.owner.call('context.collect', request, person)
  expect(new Set(batch.mock.calls.at(-1)?.[1])).toEqual(new Set(['anchor', 'old-reply']))
  pending.resolve([group('anchor', 5)])
  await older
  expect((await read()).reactions).toEqual([group('old-reply'), group('other')])
}, 6000)

it('publishes a late change only to the original source after the collection reader closes, without reopening the channel', async () => {
  const { context, next, batch, read } = await opened()
  const deferred = Promise.withResolvers<ContextMessageReactions[]>()
  batch.mockImplementationOnce(() => deferred.promise)
  next([base('first')])
  const reader = new AbortController()
  const result = await context.host.owner.call('context.collect', { source }, { ...person, signal: reader.signal })
  expect(result.page?.written).toBe(1)
  expect((await read()).events[0]?.text).toBe('visible message')
  expect((await read()).reactions).toBeUndefined()
  reader.abort()
  const changes = vi.fn()
  const watch = new AbortController()
  context.host.owner.watch(changes, () => {}, watch.signal)
  const [, ids, current, signal] = batch.mock.calls[0]!
  expect(signal.aborted).toBe(false)
  await current()
  deferred.resolve([group(ids[0]!)])
  await vi.waitFor(() => expect(changes).toHaveBeenCalledExactlyOnceWith({ kind: 'collection', source }))
  expect(signal.aborted).toBe(true)
  await expect(current()).rejects.toThrow()
  watch.abort()
  expect((await read()).reactions).toEqual([group('first')])
  expect(batch).toHaveBeenCalledOnce()
}, 6000)

it.each(['generation', 'withdrawal', 'closure'] as const)('discards a late observation after %s', async reason => {
  const { context, next, batch, read, collectPage } = await opened()
  const original = base('item')
  next([original])
  await collectPage()
  const deferred = Promise.withResolvers<ContextMessageReactions[]>()
  batch.mockImplementationOnce(() => deferred.promise)
  await collectPage()
  const [, , current, signal] = batch.mock.calls.at(-1)!
  if (reason === 'generation') {
    await context.host.owner.call('context.source', { ...settings, enabled: false }, person)
    await context.host.owner.call('context.source', settings, person)
  } else if (reason === 'withdrawal') {
    await context.grant()
    next([{ ...original, deleted: true, updatedAt: 2, text: '' }])
    await context.sync()
  } else {
    context.reopen()
    expect(signal.aborted).toBe(true)
  }
  await expect(current()).rejects.toThrow()
  deferred.resolve([group('item', 5)])
  await new Promise<void>(resolve => setImmediate(resolve))
  expect((await read()).reactions).toEqual(reason === 'withdrawal' ? undefined : [group('item')])
})

it('bounds concurrent native reads, serves the next waiting source and rechecks authority before dispatch', async () => {
  const { context, next, batch, read, collectPage } = await opened()
  const rooms = ['first', 'second', 'third', 'cancelled'].map(channelId => ({ ...source, channelId }))
  const suspended = Promise.withResolvers<ContextMessageReactions[]>()
  batch.mockImplementationOnce(() => suspended.promise).mockImplementationOnce(() => suspended.promise)
  for (const room of rooms) {
    await context.host.owner.call('context.source', { ...settings, source: room }, person)
    next([base('one')])
    await collectPage(room)
  }
  expect(batch).toHaveBeenCalledTimes(2)
  await context.host.owner.call('context.source', { ...settings, enabled: false, source: rooms[3]! }, person)
  suspended.resolve([group('one', 3)])
  await vi.waitFor(() => expect(batch).toHaveBeenCalledTimes(3))
  expect(batch.mock.calls[2]?.[0]).toEqual(rooms[2])
  expect((await read(rooms[2])).reactions).toEqual([group('one')])
  expect((await read(rooms[3])).reactions).toBeUndefined()
}, 6000)

it('queries once per 50 retained originals and limits an empty check to the newest 50 with no read-time lookup', async () => {
  const { context, next, batch, collectPage, read } = await opened()
  const seeded = new DatabaseSync(context.path)
  try {
    seeded.prepare(`INSERT INTO personal_signals(source,native,data)
      SELECT p.source, value, json_object('id',value,'at',0,'kind','text','senderId','old','text','unrelated-body')
      FROM personal_sources p, json_each(?)`).run(JSON.stringify(Array.from({ length: 3000 }, (_, i) => 'prior-' + i)))
  } finally { seeded.close() }
  const decode = vi.spyOn(JSON, 'parse')
  const first = Array.from({ length: 50 }, (_, i) => base(String(i), i + 1))
  const second = first.map(item => base('new-' + item.id, item.at + 100))
  next(first)
  await collectPage()
  next(second)
  await collectPage()
  await collectPage()
  expect(batch.mock.calls.map(call => call[1].length)).toEqual([50, 50, 50])
  expect(new Set(batch.mock.calls[2]?.[1])).toEqual(new Set(second.map(item => item.id)))
  const page = await read()
  expect(page.reactions?.map(item => item.messageId)).toEqual(page.events.map(item => item.id))
  expect(batch).toHaveBeenCalledTimes(3)
  expect(decode.mock.calls.some(([data]) => data.includes('unrelated-body'))).toBe(false)
  decode.mockRestore()
})

it('skips over-budget messages without splitting a group or losing a smaller one exactly at the UTF-8 boundary', async () => {
  const { next, batch, collectPage, read } = await opened()
  const large = { messageId: 'large', reactions: Array.from({ length: 24 }, (_, i) => ({
    key: String(i), label: 'like', count: 8, names: Array.from({ length: 8 }, () => 'n')
  })) }
  const last = group('last')
  let left = CONTEXT_REACTION_PAGE_BYTES - Buffer.byteLength(JSON.stringify([large, last]))
  for (const reaction of large.reactions) {
    reaction.names = reaction.names.map(name => {
      const bytes = Math.min(127 * 3, left)
      const chars = Math.floor(bytes / 3), suffix = Math.min(127 - chars, bytes % 3)
      left -= chars * 3 + suffix
      return name + '海'.repeat(chars) + 'a'.repeat(suffix)
    })
  }
  expect(left).toBe(0)
  next([base('large', 3), base('middle', 2), base('last')])
  batch.mockResolvedValueOnce([last, group('middle'), large])
  await collectPage()
  const result = (await read()).reactions!
  expect(result.map(row => row.messageId)).toEqual(['large', 'last'])
  expect(Buffer.byteLength(JSON.stringify(result))).toBe(CONTEXT_REACTION_PAGE_BYTES)
})

it('retains reactions on long stored messages despite transport truncation and a new hard quota', async () => {
  const { context, next, batch, collectPage, read } = await opened()
  const full = Array.from({ length: 10 }, (_, i) => ({ ...base(String(i), i + 1), text: 'a'.repeat(65_000) }))
  next(full)
  await collectPage()
  const original = await read()
  expect(original.events.some(event => event.truncated)).toBe(true)
  expect(original.reactions?.map(item => item.messageId)).toEqual(original.events.map(event => event.id))
  context.reopen(128 * 1024 * 1024)
  next([base('under-quota', 20)])
  expect((await collectPage()).page?.written).toBe(1)
  const archived = await read()
  expect(archived.events[0]?.id).toBe('under-quota')
  expect(archived.reactions?.length).toBeGreaterThan(0)
  expect(batch).toHaveBeenCalledOnce()
})

it('keeps the latest nonempty observation when an older batch completes last', async () => {
  const { batch, next, read, collectPage } = await opened()
  const stale = Promise.withResolvers<ContextMessageReactions[]>()
  next([base('original')])
  batch.mockImplementationOnce(() => stale.promise)
  await collectPage()
  batch.mockResolvedValueOnce([group('original', 4)])
  await collectPage()
  stale.resolve([group('original', 3)])
  await new Promise<void>(resolve => setImmediate(resolve))
  expect((await read()).reactions).toEqual([group('original', 4)])
})

it('bounds a missing native response, ignores its late answer and can refresh the same saved original again', async () => {
  const { batch, next, read, collectPage } = await opened()
  const stale = Promise.withResolvers<ContextMessageReactions[]>()
  next([base('original')])
  await collectPage()
  batch.mockImplementationOnce(() => stale.promise)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const timers = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const timer = new AbortController()
    setTimeout(() => timer.abort(), ms)
    return timer.signal
  })
  try {
    await collectPage()
    const signal = batch.mock.calls.at(-1)![3]
    await vi.advanceTimersByTimeAsync(5_000)
    expect(signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(15_001)
    expect(signal.aborted).toBe(true)
    stale.resolve([{ messageId: 'original', reactions: [] }])
    await vi.advanceTimersByTimeAsync(1)
    expect((await read()).reactions).toEqual([group('original')])
  } finally { timers.mockRestore(); vi.useRealTimers() }
  batch.mockResolvedValueOnce([group('original', 2)])
  await collectPage()
  expect((await read()).reactions).toEqual([group('original', 2)])
})

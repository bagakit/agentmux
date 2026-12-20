import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { afterEach, expect, test, vi } from 'vitest'
import type { ContextSignal, ContextSource, UserContextChannel, UserContextParamsMap } from '@agentmux/core'
import { ContextMux } from '../src/context/amux/index.js'
import { sourceKey } from '../src/context/human/sources.js'
import { ContextStore } from '../src/context/store.js'

const first = { adapterId: 'local', accountId: 'first', channelId: 'room' }
const second = { ...first, accountId: 'second' }
const other = { ...first, channelId: 'other' }
const person = { assertCurrent: async () => {} }
const agent = { ...person, agent: { hostId: 'local', agentSessionId: 'worker' } }
const cleanup: (() => void)[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0).reverse()) close()
})

function message(id: string, at: number, extra: Partial<ContextSignal> = {}): ContextSignal {
  return { id, at, kind: 'text', senderId: 'author', text: '春季海报定稿', ...extra }
}

function fixture(path = ':memory:') {
  const messageParts = vi.fn<NonNullable<UserContextChannel['messageParts']>>()
  const collect = vi.fn<UserContextChannel['collect']>()
  const channel = { adapterId: first.adapterId, account: vi.fn(), collect, messageParts, resource: vi.fn() }
  function open(quotaBytes?: number) {
    const store = new ContextStore(path, quotaBytes)
    const owner = new ContextMux({ path, channels: [channel], authorize: vi.fn(), profile: vi.fn() },store)
    return { store, owner }
  }
  let current = open()
  cleanup.push(() => current.owner.close())
  function configure(source: ContextSource, enabled = true) {
    current.store.sources.configure({ source, enabled, retention: 'full', displayName: '设计组' })
  }
  function append(source: ContextSource, events: ContextSignal[]) {
    const { store } = current
    const prior = store.sources.checkpoint(source).cursor
    return store.append(store.sources.access(source),prior,{ cursor: (prior ?? '') + 'x', more: false, events })
  }
  function share(source: ContextSource, subscriptionId: string) {
    const target = { spaceId: 'home', zoneId: subscriptionId,
      expectedResource: { hostId: 'local', workspaceId: 'home', workspacePath: '/fixture' } }
    current.store.grant({ userId: 'local', source, target, subscriptionId },'main')
    let prior: string | null = null
    return (events: ContextSignal[]) => {
      const cursor = (prior ?? '') + 'x'
      current.store.append({ source, subscriptionId },prior,{ cursor, more: false, events })
      prior = cursor
    }
  }
  return { channel, configure, append, share, get owner() { return current.owner },
    reopen(quotaBytes?: number) { current.owner.close(); current = open(quotaBytes) },
    search: (input: UserContextParamsMap['context.search']) => current.owner.call('context.search',input,person) }
}

function persistent() {
  const dir = mkdtempSync(join(tmpdir(),'context-search-'))
  cleanup.push(() => rmSync(dir,{ recursive: true, force: true }))
  const path = join(dir,'archive.sqlite')
  const sample = fixture(path)
  sample.configure(first)
  const db = new DatabaseSync(path)
  cleanup.push(() => db.close())
  return { sample, db }
}

test('keeps a personal type hint across reopen without publishing it or joining links across columns', async () => {
  const { sample } = persistent()
  const event = message('untyped', 1, {kind:'other', text:'{"key":"not-a-label"}'})
  sample.append(first,[event])
  Object.assign(sample.channel, {structuredParts:true})
  sample.channel.messageParts.mockImplementation((original, rich) => original.nativeType === 'saved_note' ? rich === 'structured'
    ? [{kind:'columns',sizes:[1,1]}, {kind:'text',text:'https://example.org'}, {kind:'text',text:'draft',style:{role:'tag'}}]
    : [{kind:'text',text:'draft'}] : undefined)
  const search = (text: string) => sample.search({sources:'all', text})
  expect((await search('draft')).items).toEqual([])
  sample.append(first,[{...event,nativeType:'saved_note'}])
  sample.append(first,[{...event,nativeType:'conflicting'}])
  sample.reopen()
  const hit = (await search('draft')).items[0]!
  expect(hit.ref).toEqual({source:first,sequence:1})
  expect(hit.snippet).toBe('https://example.org\ndraft')
  expect((await search('orgdraft')).items).toEqual([])
  const item = await sample.owner.call('context.item',{...hit.ref,rich:'structured'},person)
  expect(item.event).toEqual(event)
  expect(item.parts?.[0]).toEqual({kind:'columns',sizes:[1,1]})
  const read = {source:first, recent:true, bodies:true, order:'sent'} as const
  const old = await sample.owner.call('context.history',{...read,rich:'detailed'},person)
  expect(old.events[0]).not.toHaveProperty('nativeType')
  expect(old.events[0]?.parts).toEqual([{kind:'text',text:'draft'}])
  const directory = await sample.owner.call('context.sources',{source:first,rich:'structured',previews:true},person)
  expect(directory.sources[0]?.latest).not.toHaveProperty('nativeType')
  expect(directory.sources[0]?.latest?.text).toBe('https://example.org draft')
  expect(directory.sources[0]?.canReadRichHistory).toBe('structured')
  expect(sample.channel.resource).not.toHaveBeenCalled()
})

test('Host searches only saved personal sources and locates each current original across accounts', async () => {
  const sample = fixture()
  const input = { sources: 'all', text: '海报' } as const
  sample.share(other,'outside')([message('unlisted',90)])
  expect(await sample.search(input)).toEqual({ items: [], checked: 0, sourceCount: 0, next: null })
  sample.configure(first)
  sample.configure(second)
  sample.append(first,[message('same',10,{ senderName: '林晓' }),message('newer',11,{ senderId: 'other', senderName: '林晓' })])
  sample.share(second,'inside')([message('same',10,{ senderName: '林晓' })])
  sample.configure(second,false)
  await expect(sample.owner.call('context.search',input,agent)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(sample.search({ ...input, sources: [first,other] })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  const page = await sample.search({ ...input, sender: '林' })
  expect(page).toMatchObject({ checked: 3, sourceCount: 2, next: null })
  expect(page.items.map(item => item.ref)).toEqual([
    { source: first, sequence: 3 }, { source: second, sequence: 4 }, { source: first, sequence: 2 }
  ])
  for (const { ref, at, snippet, start, length, displayName } of page.items) {
    const { event } = await sample.owner.call('context.item',ref,person)
    expect({ at, snippet, displayName }).toEqual({ at: event.at, snippet: event.text, displayName: '设计组' })
    expect(snippet.slice(start,start + length)).toBe('海报')
  }
  const exact = await sample.search({ ...input, sources: [first], senderId: 'author' })
  expect(exact.items.map(item => item.ref.sequence)).toEqual([2])
  expect((await sample.search({ ...input, text: '林晓', sender: 'AuTh' })).items.map(item => item.field))
    .toEqual(['sender','sender'])
  expect(sample.channel.collect).not.toHaveBeenCalled()
  expect(sample.channel.account).not.toHaveBeenCalled()
})

test('highlights literal text in the original UTF-16 slice and searches only the selected reading', async () => {
  const sample = fixture()
  sample.configure(first)
  const long = '🙂'.repeat(400) + 'İİAb+[x]' + '🙂'.repeat(400)
  sample.append(first,[message('long',0,{ text: long }),message('card',1,{
    kind: 'card', text: '{"callback":"hidden"}', resources: ['same']
  })])
  sample.channel.messageParts.mockImplementation((event,rich) => event.id === 'card' && rich === 'styled' ? [
    { kind: 'text', text: '春季海', style: { marks: ['bold'] } },
    { kind: 'text', text: '报定稿' },
    { kind: 'link', text: '方案', href: 'https://example.org/Path' },
    { kind: 'image', resourceId: 'same', name: '图纸.png' },
    { kind: 'image', resourceId: 'same', name: '图纸.png' },
    { kind: 'file', resourceId: 'missing', name: 'hidden.pdf' }
  ] : undefined)
  const sources = [first]
  const [body] = (await sample.search({ sources, text: 'aB+[X]' })).items
  expect(body!.snippet.length).toBeLessThanOrEqual(512)
  expect(long).toContain(body!.snippet)
  expect(body!.snippet).not.toMatch(/\p{Surrogate}/u)
  expect(body!.snippet.slice(body!.start,body!.start + body!.length)).toBe('Ab+[x]')
  expect((await sample.search({ sources, text: '海报', media: 'image' })).items)
    .toMatchObject([{ field: 'body', mediaCount: 2, ref: { sequence: 2 } }])
  expect((await sample.search({ sources, text: '图纸', media: 'image' })).items).toHaveLength(1)
  expect((await sample.search({ sources, text: '方案', media: 'link' })).items).toMatchObject([{ field: 'body' }])
  expect((await sample.search({ sources, text: 'path', media: 'link' })).items)
    .toMatchObject([{ field: 'link', snippet: 'https://example.org/Path', length: 4 }])
  expect((await sample.search({ sources, text: '海报', media: 'file' })).items).toEqual([])
  expect((await sample.search({ sources, text: 'hidden' })).items).toEqual([])
  expect(sample.channel.resource).not.toHaveBeenCalled()
})

test('isolates unreadable originals and connector failures while retaining healthy results from both sources', async () => {
  const { sample, db } = persistent()
  sample.configure(second)
  sample.append(first, [
    message('last',1), message('bad-shape',2), message('bad-text',3,{ text: '海报\ud800' }),
    message('bad-author',4,{ senderName: 'A\u0085B' }), message('deleted',5,{ deleted: true, text: '' }),
    message('metadata',6,{ retained: 'metadata', text: '' }), message('miss',7,{ text: '其他消息' })
  ])
  sample.share(second,'shared')([
    message('broken',8), message('unreadable',9,{ kind: 'card', text: '{"callback":"海报"}' }), message('first',10)
  ])
  db.exec("UPDATE personal_signals SET data=json_remove(data,'$.senderId') WHERE native='bad-shape'")
  sample.channel.messageParts.mockImplementation(event => {
    if (event.id === 'broken') throw new Error('private connector error')
    return undefined
  })
  const input = { sources: 'all', text: '海报' } as const
  const page = await sample.search(input)
  expect(page).toMatchObject({ checked: 10, skipped: 5, sourceCount: 2, next: null })
  expect(page.items.map(item => item.ref)).toEqual([{ source: second, sequence: 10 }, { source: first, sequence: 1 }])
  expect(JSON.stringify(page)).not.toMatch(/callback|private connector/)
  sample.channel.messageParts.mockReset()
  const retried = await sample.search(input)
  expect(retried.skipped).toBe(4)
  expect(retried.items.map(item => item.ref.sequence)).toEqual([10,8,1])
})

test('matches visible authors without a body projection but requires observed media for a media filter', async () => {
  const sample = fixture()
  sample.configure(first)
  const author = { senderName: '李明', senderId: 'author-1', resources: ['private'] }
  sample.append(first, [
    message('card',1,{ ...author, kind: 'card', text: '{"callback":"hidden"}' }),
    message('notice',2,{ ...author, kind: 'other', text: '' }),
    message('failed',3,{ ...author, kind: 'image', text: 'hidden' })
  ])
  sample.channel.messageParts.mockImplementation(event => {
    if (event.id === 'failed') throw new Error('projection failed')
    return undefined
  })
  const input = { sources: [first], text: '李明', senderId: 'author-1' }
  const byName = await sample.search(input)
  expect(byName.items.map(item => [item.ref.sequence,item.field,item.snippet,item.mediaCount]))
    .toEqual([3,2,1].map(sequence => [sequence,'sender','李明',0]))
  expect(byName).not.toHaveProperty('skipped')
  const byId = await sample.search({ sources: [first], text: 'AUTHOR-1', sender: '李' })
  expect(byId.items.map(item => item.snippet)).toEqual(['author-1','author-1','author-1'])
  for (const media of ['image','link'] as const) expect((await sample.search({ ...input, media })).items).toEqual([])
  expect((await sample.search({ ...input, text: 'hidden' })).items).toEqual([])
})

test('resumes after an entire page of failed projections without rechecking or losing the next original', async () => {
  const sample = fixture()
  sample.configure(first)
  sample.append(first,[message('healthy',1), ...Array.from({ length: 100 }, (_,index) => message(`bad-${index}`,1))])
  sample.channel.messageParts.mockImplementation(event => {
    if (event.id !== 'healthy') throw new Error('projection failed')
    return undefined
  })
  const input = { sources: [first], text: '海报' }
  const skipped = await sample.search(input)
  expect(skipped).toMatchObject({ checked: 100, skipped: 100, items: [], next: { at: 1, sequence: 2 } })
  const page = await sample.search({ ...input, cursor: skipped.next! })
  expect(page).toMatchObject({ checked: 1, items: [{ ref: { sequence: 1 } }], next: null })
  expect(page).not.toHaveProperty('skipped')
  expect(sample.channel.messageParts).toHaveBeenCalledTimes(101)
})

test('counts unreadable legacy rows once across pages alongside real zero timestamps and retries a locked read', async () => {
  const { sample, db } = persistent()
  sample.configure(second)
  sample.append(first,[message('epoch',0), ...Array.from({ length: 100 }, (_,index) => message(`lost-${index}`,1))])
  db.exec("UPDATE personal_signals SET data=CASE WHEN seq=2 THEN '{}' ELSE 'invalid' END WHERE seq>1")
  sample.share(second,'shared')([message('another',0)])
  const input = { sources: 'all', text: '海报' } as const
  const page = await sample.search(input)
  expect(page).toMatchObject({ checked: 100, skipped: 99, items: [{ at: 0, ref: { sequence: 102 } }],
    next: { at: 0, sequence: 3 } })
  const resume = { ...input, cursor: page.next! }
  db.exec('BEGIN EXCLUSIVE')
  try { await expect(sample.search(resume)).rejects.toThrow(/locked/i) }
  finally { db.exec('ROLLBACK') }
  expect(await sample.search(resume)).toMatchObject({ checked: 2, skipped: 1, next: null,
    items: [{ at: 0, ref: { sequence: 1 } }] })
  const dated = await sample.search({ ...input, range: { from: 0, to: 1 } })
  expect(dated.items.map(item => item.ref.sequence)).toEqual([102,1])
  expect(dated).not.toHaveProperty('skipped')
})

test('never emits a damaged timestamp as the continuation at the scan boundary', async () => {
  const { sample, db } = persistent()
  sample.append(first,[message('healthy',1), message('damaged',2),
    ...Array.from({ length: 99 }, (_,index) => message(`miss-${index}`,3,{ text: '其他消息' }))])
  db.exec("UPDATE personal_signals SET data=json_set(data,'$.at',1.5) WHERE native='damaged'")
  const input = { sources: [first], text: '海报' }
  const page = await sample.search(input)
  expect(page).toMatchObject({ checked: 99, items: [], next: { at: 3, sequence: 3 } })
  expect(page).not.toHaveProperty('skipped')
  expect(await sample.search({ ...input, cursor: page.next! })).toMatchObject({
    checked: 2, skipped: 1, items: [{ ref: { sequence: 1 } }], next: null
  })
  db.exec("UPDATE personal_signals SET data=json_set(data,'$.at',2.5) WHERE seq>2")
  await expect(sample.search(input)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(await sample.search({ ...input, range: { from: 1, to: 2 } })).toMatchObject({
    checked: 2, skipped: 1, items: [{ ref: { sequence: 1 } }], next: null
  })
  expect(await sample.search({ ...input, range: { from: 2, to: 3 } })).toEqual({
    checked: 99, skipped: 99, sourceCount: 1, items: [], next: null
  })
})

test('continues after 100 misses through equal milliseconds and the inclusive lower bound', async () => {
  const sample = fixture()
  sample.configure(first)
  sample.configure(second)
  sample.append(first,[message('early',0),message('first',10)])
  sample.append(second,[message('second',10)])
  sample.share(first,'shared')(Array.from({ length: 100 },(_,index) => message(`miss-${index}`,10,{ text: '空' })))
  sample.append(second,[message('outside',11)])
  const input = { sources: [first,second], text: '报', range: { from: 0, to: 11 }, limit: 1 }
  const empty = await sample.search(input)
  expect(empty).toMatchObject({ checked: 100, items: [], next: { at: 10, sequence: 4 } })
  expect(sample.channel.messageParts).toHaveBeenCalledTimes(100)
  let cursor = empty.next!
  for (const sequence of [3,2,1]) {
    const page = await sample.search({ ...input, sources: [second,first], cursor })
    expect(page).toMatchObject({ checked: 1, items: [{ ref: { sequence } }] })
    if (sequence === 1) expect(page.next).toBeNull()
    else {
      expect(page.next).toMatchObject({ at: 10, sequence })
      expect(page.next!.revision).not.toBe(cursor.revision)
      cursor = page.next!
    }
  }
  expect(sample.channel.messageParts).toHaveBeenCalledTimes(103)
})

test('refuses a cursor moved to another existing position even across sources at the same millisecond', async () => {
  const sample = fixture()
  sample.configure(first)
  sample.configure(second)
  sample.append(first,[message('old',0),message('middle',1)])
  sample.share(second,'live')([message('latest',1)])
  const input = { sources: [first,second], text: '海报', limit: 1 }
  const cursor = (await sample.search(input)).next!
  expect(cursor).toMatchObject({ at: 1, sequence: 3 })
  sample.channel.messageParts.mockClear()
  for (const other of [{ at: 1, sequence: 2 }, { at: 0, sequence: 1 }]) {
    await expect(sample.search({ ...input, cursor: { ...cursor, ...other } })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  }
  expect(sample.channel.messageParts).not.toHaveBeenCalled()
  const page = await sample.search({ ...input, cursor })
  expect(page.items.map(item => item.ref.sequence)).toEqual([2])
  await expect(sample.search({ ...input, cursor: { ...cursor, revision: page.next!.revision } })).rejects.toThrow(/refresh/i)
  expect(await sample.search({ ...input, cursor })).toEqual(page)
})

test('resumes after reopen and cancellation but refreshes changed selections, queries and in-place completions', async () => {
  const { sample, db } = persistent()
  const middle = message('middle',20,{ text: '另一条' })
  sample.append(first,[message('oldest',0),middle,message('hit',10),message('newest',30,{ text: '另一条' })])
  const input = { sources: [first], text: '海报', limit: 1 }
  const page = await sample.search(input)
  expect(page).toMatchObject({ checked: 3, next: { at: 10, sequence: 3 } })
  const resume = { ...input, cursor: page.next! }
  const all = await sample.search({ ...input, sources: 'all' })
  sample.reopen()
  const snapshot = () => db.prepare('PRAGMA data_version').get()
  const before = snapshot()
  const stop = new AbortController()
  sample.channel.messageParts.mockClear()
  const pending = sample.owner.call('context.search',resume,{
    signal: stop.signal,
    async assertCurrent() { await Promise.resolve(); stop.signal.throwIfAborted() }
  })
  stop.abort(new Error('cancelled'))
  await expect(pending).rejects.toThrow('cancelled')
  expect(sample.channel.messageParts).not.toHaveBeenCalled()
  expect(await sample.search(resume)).toMatchObject({ checked: 1, items: [{ ref: { sequence: 1 } }], next: null })
  expect(snapshot()).toEqual(before)
  for (const changed of [{ text: '另一条' },{ sender: 'author' },{ media: 'link' as const },
    { cursor: { ...resume.cursor, at: 9 } },{ sources: 'all' as const }])
    await expect(sample.search({ ...resume, ...changed })).rejects.toThrow(/refresh/i)
  sample.configure(second)
  await expect(sample.search({ ...input, sources: 'all', cursor: all.next! })).rejects.toThrow(/refresh/i)
  sample.append(second,[message('unrelated',40)])
  expect((await sample.search(resume)).items[0]!.ref.sequence).toBe(1)
  const ref = { source: first, sequence: 2 }
  expect((await sample.owner.call('context.item',ref,person)).event.senderName).toBeUndefined()
  sample.append(first,[{ ...middle, senderName: '海报作者' }])
  expect((await sample.owner.call('context.item',ref,person)).event.senderName).toBe('海报作者')
  await expect(sample.search(resume)).rejects.toThrow(/refresh/i)
  const refreshed = await sample.search(input)
  expect(refreshed.items).toMatchObject([{ ref, field: 'sender' }])
  sample.append(first,[message('backfill',5)])
  await expect(sample.search({ ...input, cursor: refreshed.next! })).rejects.toThrow(/refresh/i)
})

test('does not rebuild a rolled-back reply index for every collection page under the same quota', () => {
  const { sample, db } = persistent()
  const publish = sample.share(first,'live')
  publish(Array.from({length: 256},(_,i) => message('reply-' + i,i,{ parentId: 'original' })))
  db.exec('DROP INDEX by_channel_parent; VACUUM')
  const page = Number(db.prepare('PRAGMA page_size').get()!.page_size)
  const quota = (Number(db.prepare('PRAGMA page_count').get()!.page_count) + 1) * page
  sample.reopen(quota)
  const writes = vi.spyOn(DatabaseSync.prototype,'exec')
  for (let i = 0; i < 3; i++) expect(sample.append(first,[message('tail-' + i,500+i)])?.page.written).toBe(1)
  expect(writes.mock.calls.filter(([sql]) => sql.includes('CREATE INDEX IF NOT EXISTS by_channel_parent'))).toHaveLength(1)
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE name='by_channel_parent'").get()).toBeUndefined()
  sample.reopen()
  sample.append(first,[message('later',600)])
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE name='by_channel_parent'").get()).toBeDefined()
})

test('keeps search initialization inside quota without consuming the next collection page', async () => {
  const { sample, db } = persistent()
  sample.append(first,[message('first',1)])
  db.exec('VACUUM')
  const size = () => Number(db.prepare('PRAGMA page_count').get()!.page_count) * Number(db.prepare('PRAGMA page_size').get()!.page_size)
  const quota = size()
  sample.reopen(quota)
  const input = { sources: [first], text: '海报' }
  await expect(sample.search(input)).rejects.toMatchObject({ code: 'CONTEXT_STORAGE_QUOTA_EXCEEDED' })
  expect(size()).toBe(quota)
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'personal_search_%'").all()).toEqual([])
  expect(sample.append(first,[message('second',2)])?.page.written).toBe(1)
  expect(size()).toBe(quota)
  sample.reopen()
  expect((await sample.search(input)).items.map(item => item.ref.sequence)).toEqual([2,1])
})

test('keeps a hit across unrelated writes but refuses a changed row for both location and full text', async () => {
  const sample = fixture()
  sample.configure(first)
  sample.append(first,[message('original',1)])
  const [hit] = (await sample.search({ sources: [first], text: '海报' })).items
  const item = () => sample.owner.call('context.item',{ ...hit!.ref, expectedVersion: hit!.version },person)
  const locate = () => sample.owner.call('context.history',{ source: first, recent: true, order: 'sent',
    anchor: hit!.ref.sequence, expectedVersion: hit!.version },person)
  sample.append(first,[message('other',2)])
  expect((await item()).event.id).toBe('original')
  expect((await locate()).events.some(row => row.id === 'original')).toBe(true)
  sample.append(first,[message('original',1,{ senderName: 'new name' })])
  await expect(item()).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  await expect(locate()).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect((await sample.owner.call('context.item',hit!.ref,person)).event.senderName).toBe('new name')
})

test('shared appends, edits and withdrawals retire the cursor and the old exact reference', async () => {
  const sample = fixture()
  sample.configure(first)
  sample.append(first,[message('a',0),message('b',1)])
  const publish = sample.share(first,'live')
  const input = { sources: [first], text: '海报', limit: 1 }
  for (const update of [message('shared',9),message('shared',9,{ mentions: ['member'] }),
    message('shared',9,{ updatedAt: 10, text: '海报修订' }),
    message('shared',9,{ deleted: true, text: '', updatedAt: 11 })]) {
    const page = await sample.search(input)
    publish([update])
    await expect(sample.search({ ...input, cursor: page.next! })).rejects.toThrow(/refresh/i)
    if (update.mentions)
      expect((await sample.owner.call('context.item',page.items[0]!.ref,person)).event.mentions).toEqual(update.mentions)
    if (update.updatedAt)
      await expect(sample.owner.call('context.item',page.items[0]!.ref,person)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  }
  expect(await sample.search(input)).toMatchObject({ checked: 2, items: [{ ref: { sequence: 2 } }] })
  expect((await sample.search({ ...input, text: '修订' })).items).toEqual([])
})

test('seeks both sent indexes and fetches just the winning body as unrelated archives grow', async () => {
  const { sample, db } = persistent()
  sample.append(first,[message('a',1),message('b',2)])
  sample.share(first,'live')([message('c',2)])
  const input = { sources: [first], text: '海报', limit: 1 }
  const cursor = (await sample.search(input)).next!
  async function measure(request: UserContextParamsMap['context.search']) {
    sample.channel.messageParts.mockClear()
    const prepared = vi.spyOn(DatabaseSync.prototype,'prepare')
    const reads = vi.spyOn(StatementSync.prototype,'get')
    try {
      const page = await sample.search(request)
      const statements = prepared.mock.calls.map(([sql]) => sql)
      const bodies = reads.mock.results.flatMap(result => result.type === 'return' && result.value?.data ? [result.value.data] : [])
      const calls = reads.mock.calls.length
      return { page, statements, calls, bodies, projected: sample.channel.messageParts.mock.calls.map(([event]) => event.id) }
    } finally {
      reads.mockRestore()
      prepared.mockRestore()
    }
  }
  const targeted = await measure({ ...input, cursor })
  expect(targeted.page).toMatchObject({ checked: 1, items: [{ ref: { sequence: 2 } }], next: { at: 2, sequence: 2 } })
  expect(targeted.projected).toEqual(['b'])
  expect(targeted.bodies).toHaveLength(1)
  const all = await measure({ ...input, sources: 'all' })
  expect(all.projected).toEqual(['c'])
  expect(all.bodies).toHaveLength(1)
  const allNext = await measure({ ...input, sources: 'all', cursor: all.page.next! })
  expect(allNext.projected).toEqual(['b'])
  const changes = () => Number(db.prepare('SELECT total_changes() AS total').get()!.total)
  const before = changes()
  const add = db.prepare('INSERT INTO channels(source) VALUES (?)')
  const save = db.prepare("INSERT INTO personal_sources VALUES (?,1,'full',1,NULL,NULL,0,NULL,NULL,NULL,NULL,0,NULL)")
  const record = ['signals','personal_signals'].map(table => db.prepare(`INSERT INTO ${table} VALUES (?,?,?,?)`))
  db.exec('BEGIN')
  const extra = 512
  const keys: string[] = []
  for (let index = 0; index < extra; index++) {
    const key = sourceKey({ ...second, channelId: String(index) })
    add.run(key)
    save.run(key)
    keys.push(key)
  }
  db.exec('COMMIT')
  const emptySources = await measure({ ...input, sources: 'all' })
  const emptyNext = await measure({ ...input, sources: 'all', cursor: emptySources.page.next! })
  expect(emptySources.page.sourceCount).toBe(extra + 1)
  expect([emptySources.calls,emptyNext.calls]).toEqual([all.calls,allNext.calls])
  db.exec('BEGIN')
  const unrelated = JSON.stringify(message('other',1,{ text: '其他消息' }))
  for (const [index,key] of keys.entries()) record[index % 2]!.run(index + 4,key,'other',unrelated)
  db.exec('COMMIT')
  expect(changes() - before).toBe(extra * 3)
  db.exec('DELETE FROM signals WHERE seq=4')
  expect(changes() - before).toBe(extra * 3 + 1)
  expect(await measure({ ...input, cursor })).toEqual(targeted)
  const expanded = await measure({ ...input, sources: 'all' })
  expect(expanded.page).toMatchObject({ sourceCount: extra + 1, checked: 1, items: all.page.items })
  expect(expanded.bodies).toEqual(all.bodies)
  expect(expanded.projected).toEqual(all.projected)
  expect(expanded.statements).toEqual(all.statements)
  const expandedNext = await measure({ ...input, sources: 'all', cursor: expanded.page.next! })
  expect(expandedNext.page).toMatchObject({ sourceCount: extra + 1, checked: 1, items: allNext.page.items })
  expect(expandedNext.projected).toEqual(allNext.projected)
  expect(expandedNext.bodies).toEqual(allNext.bodies)
  expect(expanded.calls - all.calls).toBeLessThanOrEqual(extra - 1)
  expect(expandedNext.calls - allNext.calls).toBeLessThanOrEqual(2 * (extra - 1))
  const plan = targeted.statements.flatMap(sql => db.prepare('EXPLAIN QUERY PLAN ' + sql).all().map(row => String(row.detail)))
  expect(plan.filter(step => /\bSCAN\b|TEMP B-TREE/.test(step) && !step.includes('context_identity'))).toEqual([])
  for (const index of ['by_channel','by_personal'])
    expect(plan.some(step => step.includes(`COVERING INDEX ${index} (source=?)`))).toBe(true)
  for (const index of ['by_channel_at','by_personal_at']) {
    const seeks = plan.filter(step => step.includes(`COVERING INDEX ${index} `))
    expect(seeks.some(step => step.includes('rowid<?'))).toBe(true)
    expect(seeks.some(step => step.includes('<expr><?'))).toBe(true)
  }
  const sparse = { sources: 'all', text: '海报' } as const
  let page = await sample.search(sparse)
  expect(page.items.map(item => item.ref.sequence)).toEqual([3,2])
  for (const sequence of [418,318,218,118,18]) {
    expect(page).toMatchObject({ checked: 100, next: { at: 1, sequence } })
    page = await sample.search({ ...sparse, cursor: page.next! })
  }
  expect(page).toMatchObject({ checked: 14, next: null, items: [{ ref: { source: first, sequence: 1 } }] })
})

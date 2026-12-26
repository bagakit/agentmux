import { DatabaseSync, StatementSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { parseUserContextResult, type ContextSignal, type UserContextChannel } from '@agentmux/core'
import { ContextMux } from '../src/context/amux/index.js'
import { ContextStore } from '../src/context/store.js'

const source = { adapterId:'fixture', accountId:'account', channelId:'chat' }
const other = { ...source, accountId:'other' }
const caller = { assertCurrent:async () => {} }
const read = { source, rich:true, recent:true, bodies:true, order:'sent' } as const
const detailed = { ...read, rich: 'detailed' } as const
const avatarDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const message = (id: number, senderId = 'same'): ContextSignal => ({
  kind:'text', text:'hello', senderId, at:id, id:String(id)
})
const cleanup = new Set<() => void>()
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const action of [...cleanup].reverse()) action()
  cleanup.clear()
})

function fixture(events: ContextSignal[], quota?: number, capabilities?: UserContextChannel['capabilities']) {
  const dir = mkdtempSync(join(tmpdir(),'context-people-'))
  cleanup.add(() => rmSync(dir,{recursive:true,force:true}))
  const path = join(dir,'context.sqlite')
  const senderProfiles = vi.fn<NonNullable<UserContextChannel['senderProfiles']>>(async (_source, ids, current) => {
    await current()
    return ids.map(senderId => ({senderId,avatarDataUrl,name:'Ada'}))
  })
  const channel: UserContextChannel = {
    adapterId:source.adapterId, account:async () => source.accountId, senderProfiles, ...(capabilities && { capabilities }),
    async collect(_,cursor,current) {
      await current()
      return {cursor:(cursor ?? '') + 'x',more:false,events}
    }
  }
  function open() {
    const store = new ContextStore(path, quota)
    const owner = new ContextMux({path,channels:[channel],authorize:vi.fn(),profile:vi.fn()},store)
    const close = () => { cleanup.delete(close); owner.close() }
    cleanup.add(close)
    return {store,owner,close}
  }
  const first = open()
  first.store.sources.configure({source,enabled:true,retention:'full'})
  return {...first,path,open,senderProfiles,channel}
}

const day = 86_400_000
const automatic = { source, enabled: true, retention: 'full', continuous: true } as const

it.each([false, true])('fills only the avatar of a saved author on automatic collection (empty=%s)', async empty => {
  vi.useFakeTimers()
  const events = [{ ...message(1), senderName: 'Local' }]
  const { owner, store, channel, senderProfiles } = fixture(events)
  const collect = vi.spyOn(channel, 'collect')
  channel.conversationAvatar = vi.fn(async () => avatarDataUrl)
  if (empty) {
    store.append(store.sources.access(source), null, { cursor: 'initial', events, more: false })
    events.length = 0
  }
  senderProfiles.mockResolvedValueOnce([{ senderId: 'same', avatarDataUrl, name: 'Private',
    alternateName: 'Other', jobTitle: 'Title' }])
  await owner.call('context.source', automatic, caller)
  await vi.advanceTimersByTimeAsync(1000)
  expect(collect).toHaveBeenCalledOnce()
  expect(senderProfiles.mock.calls.map(call => call[1])).toEqual([['same']])
  expect(channel.conversationAvatar).not.toHaveBeenCalled()
  const local = [{ senderId: 'same', observedAt: expect.any(Number), name: 'Local', avatarDataUrl }]
  expect((await owner.call('context.history', detailed, caller)).people).toEqual(local)
  if (!empty) {
    const chat = { ...source, channelId: 'second' }
    store.sources.configure({ source: chat, enabled: true, retention: 'full' })
    store.append(store.sources.access(chat), null, { cursor: 'prior', events: [message(0)], more: false })
    expect((await owner.call('context.history', { ...read, source: chat }, caller)).people).toEqual(local)
  }

  senderProfiles.mockResolvedValueOnce([{ senderId: 'same', name: 'Manual', alternateName: 'Alias', jobTitle: 'Editor' }])
  const saved = await owner.call('context.collect', { source }, caller)
  expect(saved.page?.received).toBe(events.length)
  expect(senderProfiles.mock.calls.map(args => args[4])).toEqual([undefined, { skipAvatarFor: ['same'] }])
  expect(channel.conversationAvatar).toHaveBeenCalledOnce()
  await owner.call('context.collect', { source }, caller)
  expect(senderProfiles).toHaveBeenCalledTimes(2)
  expect((await owner.call('context.history', detailed, caller)).people).toEqual([
    { senderId: 'same', name: 'Manual', alternateName: 'Alias', jobTitle: 'Editor', observedAt: expect.any(Number), avatarDataUrl }
  ])
})

it('shares in-flight reservations and separates the manual card from a same-time automatic thumbnail', async () => {
  vi.useFakeTimers()
  const events = [message(1)]
  const { owner, senderProfiles } = fixture(events)
  const automaticRead = Promise.withResolvers<void>()
  const manualRead = Promise.withResolvers<void>()
  const otherAvatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  senderProfiles.mockImplementationOnce(async () => {
    await automaticRead.promise
    return [{ senderId: 'same', name: 'Automatic', avatarDataUrl }]
  }).mockImplementationOnce(async () => {
    await manualRead.promise
    return [{ senderId: 'same', name: 'Manual', avatarDataUrl: otherAvatar },
      { senderId: 'new', name: 'New', avatarDataUrl: otherAvatar }]
  })
  await owner.call('context.source', automatic, caller)
  await vi.advanceTimersByTimeAsync(1_000)
  await owner.call('context.collect', { source }, caller)
  expect(senderProfiles).toHaveBeenCalledOnce()
  automaticRead.resolve()
  await vi.advanceTimersByTimeAsync(0)
  events.push(message(2, 'new'))
  await owner.call('context.collect', { source }, caller)
  await owner.call('context.collect', { source }, caller)
  expect(senderProfiles.mock.calls.map(args => args[4])).toEqual([undefined, { skipAvatarFor: ['same'] }])
  manualRead.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect((await owner.call('context.history', detailed, caller)).people).toMatchObject([
    { senderId: 'new', name: 'New', avatarDataUrl: otherAvatar }, { senderId: 'same', name: 'Manual', avatarDataUrl }
  ])
})

it('resumes older authors without repeating the first batch, even across chats and a Host reopen', async () => {
  vi.useFakeTimers()
  const { owner, store, open, close, senderProfiles } = fixture([])
  const older = Array.from({ length: 12 }, (_, i) => message(i + 1, 'writer-' + i))
  const repeats = Array.from({ length: 46 }, (_, i) => message(100 + i, 'active'))
  store.append(store.sources.access(source), null, { events: older, cursor: 'older', more: false })
  store.append(store.sources.access(source), 'older', {
    events: [...repeats, message(200, 'system'), { ...message(201, 'gone'), deleted: true, text: '' },
      { ...message(202, 'doc'), kind: 'document', text: '' }, message(203, 'active')], cursor: 'latest', more: false
  })
  const sibling = { ...source, channelId: 'sibling' }
  store.sources.configure({ ...automatic, source: sibling })
  store.append(store.sources.access(sibling), null, { events: [message(204, 'active')], cursor: 'other', more: false })
  await owner.call('context.source', automatic, caller)
  await vi.advanceTimersByTimeAsync(1000)
  expect(senderProfiles.mock.calls.flatMap(call => call[1])).toEqual(['active'])
  close()
  const restored = open()
  await vi.advanceTimersByTimeAsync(120_000)
  const requests = senderProfiles.mock.calls.map(call => call[1])
  expect(requests.map(ids => ids.length)).toEqual([1, 8, 4])
  expect(requests.flat().sort()).toEqual(['active', ...older.map(row => row.senderId)].sort())
  expect((await restored.owner.call('context.history', { ...read, source: sibling }, caller)).people?.[0])
    .toMatchObject({ senderId: 'active', avatarDataUrl })
  expect((await restored.owner.call('context.history', { ...read, limit: 20 }, caller)).events).toHaveLength(20)
  await vi.advanceTimersByTimeAsync(120_000)
  expect(senderProfiles).toHaveBeenCalledTimes(3)
})

it('retries an unconfirmed directory batch after recovery without cooling the whole archive for a day', async () => {
  vi.useFakeTimers()
  const { owner, store, senderProfiles, channel, close, open } = fixture([])
  const authors = Array.from({ length: 17 }, (_, i) => message(i + 1, 'writer-' + i))
  store.append(store.sources.access(source), null, { events: authors, cursor:'prior', more:false })
  vi.spyOn(channel, 'collect').mockRejectedValueOnce(Error('offline'))
  senderProfiles.mockRejectedValueOnce(Error('original account unavailable'))
  await owner.call('context.source', automatic, caller)
  await vi.advanceTimersByTimeAsync(1000)
  expect(senderProfiles).toHaveBeenCalledOnce()
  const first = senderProfiles.mock.calls[0]![1]
  await vi.advanceTimersByTimeAsync(15_000)
  expect(senderProfiles).toHaveBeenCalledOnce()
  close()
  const restored = open()
  await vi.advanceTimersByTimeAsync(44_999)
  expect(senderProfiles).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(senderProfiles.mock.calls[1]![1]).toEqual(first)
  expect(senderProfiles.mock.calls.slice(1).flatMap(call => call[1]).sort()).toEqual(authors.map(row => row.senderId).sort())
  expect((await restored.owner.call('context.history', { ...read, limit:20 }, caller)).people?.filter(row => row.avatarDataUrl)).toHaveLength(17)
})

it('lets older authors finish when the same unavailable directory batch keeps failing', async () => {
  vi.useFakeTimers()
  const { owner, store, senderProfiles } = fixture([])
  const authors = Array.from({ length: 10 }, (_, i) => message(i + 1, 'writer-' + i))
  store.append(store.sources.access(source), null, { events: authors, cursor:'prior', more:false })
  senderProfiles.mockRejectedValueOnce(Error('offline')).mockRejectedValueOnce(Error('still offline'))
  await owner.call('context.source', automatic, caller)
  await vi.advanceTimersByTimeAsync(180_000)
  expect(senderProfiles.mock.calls.map(args => args[1].length)).toEqual([8,8,2])
  const saved = async () => (await owner.call('context.history', read, caller)).people?.filter(row => row.avatarDataUrl)
  expect((await saved())?.map(row => row.senderId)).toEqual(['writer-1','writer-0'])
  await vi.advanceTimersByTimeAsync(300_000)
  expect(await saved()).toHaveLength(10)
  expect(senderProfiles).toHaveBeenCalledTimes(4)
})

it('retries only unresolved avatar bytes while preserving other pictures and confirmed misses', async () => {
  vi.useFakeTimers()
  const events = [message(1,'loaded'), message(2,'missing'), message(3,'pending')]
  const { owner, senderProfiles } = fixture(events)
  senderProfiles.mockResolvedValueOnce([
    { senderId:'loaded', avatarDataUrl }, { senderId:'missing', name:'Not retained' },
    { senderId:'pending', name:'Not retained', avatarUnavailable:true }
  ])
  await owner.call('context.source', automatic, caller)
  await vi.advanceTimersByTimeAsync(1000)
  events.length = 0
  const page = await owner.call('context.history', detailed, caller)
  expect(page.people?.filter(p => p.avatarDataUrl)).toHaveLength(1)
  expect(JSON.stringify(page)).not.toMatch(/Not retained|avatarUnavailable/u)
  await vi.advanceTimersByTimeAsync(120_000)
  expect(senderProfiles.mock.calls.slice(1).map(call => call[1])).toEqual([['pending']])
  expect((await owner.call('context.history', detailed, caller)).people?.filter(p => p.avatarDataUrl)).toHaveLength(2)
})

it('keeps successful lookups for 15 days, retries confirmed misses after a day and permits manual repair', async () => {
  vi.useFakeTimers()
  const events = [message(1)]
  const { owner, senderProfiles } = fixture(events)
  senderProfiles.mockResolvedValueOnce([]).mockResolvedValueOnce([])
  await owner.call('context.source', automatic, caller)
  await vi.advanceTimersByTimeAsync(1_000)
  events.length = 0
  const first = Date.now()
  async function checkAt(at: number) {
    vi.setSystemTime(at - 60_000)
    await vi.advanceTimersByTimeAsync(60_000)
  }
  await checkAt(first + day - 1)
  expect(senderProfiles).toHaveBeenCalledOnce()
  await checkAt(first + day + 60_000)
  expect(senderProfiles).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(310_000)
  await owner.call('context.collect', { source }, caller)
  expect(senderProfiles).toHaveBeenCalledTimes(3)
  const success = Date.now()
  const original = await owner.call('context.history', detailed, caller)
  expect(original.people?.[0]).toMatchObject({ name: 'Ada', avatarDataUrl })
  await checkAt(success + 15 * day - 1)
  await owner.call('context.collect', { source }, caller)
  expect(senderProfiles).toHaveBeenCalledTimes(3)
  senderProfiles.mockRejectedValueOnce(Error('offline'))
  await checkAt(success + 15 * day + 60_000)
  expect(senderProfiles).toHaveBeenCalledTimes(4)
  expect((await owner.call('context.history', detailed, caller)).people).toEqual(original.people)
  const replacement = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  senderProfiles.mockResolvedValueOnce([{ senderId:'same', avatarDataUrl:replacement }])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(senderProfiles).toHaveBeenCalledTimes(5)
  expect((await owner.call('context.history', detailed, caller)).people).toEqual([
    { ...original.people![0], avatarDataUrl:replacement }
  ])
})

it('paces automatic batches and retries an abandoned claim without losing older authors', async () => {
  vi.useFakeTimers()
  const events = Array.from({ length: 18 }, (_, i) => message(i + 1, 'author-' + i))
  const { owner, senderProfiles, open, close } = fixture(events)
  const times: number[] = []
  senderProfiles.mockImplementationOnce(async () => {
    times.push(Date.now())
    return new Promise(() => {})
  }).mockImplementation(async (_, ids) => {
    times.push(Date.now())
    return ids.map(senderId => ({senderId,avatarDataUrl}))
  })
  await owner.call('context.source', automatic, caller)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(times).toHaveLength(1)
  const abandoned = senderProfiles.mock.calls[0]!
  events.length = 0
  close()
  expect(abandoned[3].aborted).toBe(true)
  const restored = open()
  await vi.advanceTimersByTimeAsync(180_000)
  expect(times.slice(1).every((time, i) => time - times[i]! >= 3_000)).toBe(true)
  expect(senderProfiles.mock.calls.slice(1).flatMap(call => call[1]).sort()).toEqual(
    Array.from({ length:18 }, (_, i) => 'author-' + i).sort())
  expect((await restored.owner.call('context.history', { ...read, limit:20 }, caller)).people?.filter(row => row.avatarDataUrl)).toHaveLength(18)
})

it('moves past a repeatedly stalled automatic batch without skipping the following authors', async () => {
  vi.useFakeTimers()
  const { owner, senderProfiles, store } = fixture([])
  const events = Array.from({length:17}, (_, i) => message(i + 1, 'author-' + i))
  store.append(store.sources.access(source), null, { events, cursor:'earlier', more:false })
  senderProfiles.mockImplementation(async (_, ids) => {
    if (ids.includes('author-16')) return new Promise(() => {})
    return ids.map(senderId => ({senderId,avatarDataUrl}))
  })
  await owner.call('context.source', automatic, caller)
  await vi.advanceTimersByTimeAsync(120_000)
  const calls = senderProfiles.mock.calls
  expect(calls[0]![3].aborted).toBe(true)
  expect(calls.flatMap(args => args[1]).sort()).toEqual(events.map(row => row.senderId).sort())
  const page = await owner.call('context.history', { ...read, limit:20 }, caller)
  expect(page.people?.filter(row => row.avatarDataUrl)).toHaveLength(9)
})

it('releases stalled workers at the deadline and merges waiting pages by identity', async () => {
  vi.useFakeTimers()
  const events = [message(1)]
  const { owner, senderProfiles } = fixture(events)
  senderProfiles.mockImplementationOnce(() => new Promise(() => {})).mockImplementationOnce(() => new Promise(() => {}))
  for (const id of [1,2,3,4,5]) {
    events[0] = message(id, 'writer' + Math.min(4,id))
    await owner.call('context.collect', { source }, caller)
  }
  await vi.advanceTimersByTimeAsync(29_999)
  expect(senderProfiles).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(senderProfiles.mock.calls.slice(0,2).every(args => args[3].aborted)).toBe(true)
  expect(senderProfiles.mock.calls.slice(2).map(args => [...args[1]].sort())).toEqual([['writer3','writer4']])
  expect((await owner.call('context.history', read, caller)).people?.filter(row => row.avatarDataUrl)).toHaveLength(2)
})

it('honors profile backoff across chats and Host reopen, and cancels a revoked automatic sweep', async () => {
  vi.useFakeTimers()
  const events = [message(1,'first')]
  const { owner, store, senderProfiles, open, close } = fixture(events)
  const sibling = { ...source, channelId:'second' }
  store.sources.configure({ ...automatic, source:sibling })
  const until = Date.now() + 93_000
  senderProfiles.mockRejectedValueOnce(Object.assign(Error('too fast'), { retryAt:until }))
  await owner.call('context.source', automatic, caller)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(senderProfiles).toHaveBeenCalledOnce()
  close()
  events[0] = message(2,'second')
  const restored = open()
  await vi.advanceTimersByTimeAsync(until - Date.now() - 1)
  expect(senderProfiles).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(75_000)
  expect(senderProfiles.mock.calls.slice(1).flatMap(call => call[1]).sort()).toEqual(['first','second'])
  events[0] = message(3,'third')
  senderProfiles.mockImplementation(() => new Promise(() => {}))
  await vi.advanceTimersByTimeAsync(60_000)
  const hanging = senderProfiles.mock.calls.at(-1)!
  expect(hanging[1]).toContain('third')
  await restored.owner.call('context.source', { ...automatic, source:hanging[0], continuous:false }, caller)
  expect(hanging[3].aborted).toBe(true)
})

it('bounds discovery on a large archive, protects recent speakers and cools evicted images across checks', async () => {
  vi.useFakeTimers()
  const { owner, store, senderProfiles, path } = fixture([])
  const db = new DatabaseSync(path)
  try {
    // Seed more than the former thumbnail budget, including a large unrelated source.
    const unrelated = { ...source, channelId: 'unrelated' }
    store.sources.configure({ source: unrelated, retention: 'full', enabled: true })
    const insert = db.prepare(`WITH RECURSIVE authors(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM authors WHERE i<?)
      INSERT INTO personal_signals(seq,source,native,data)
      SELECT i+?, ?, CAST(i AS TEXT),
        json_object('kind','text','text','content','senderId',? || i,'at',i,'id',CAST(i AS TEXT)) FROM authors`)
    insert.run(260, 0, JSON.stringify(source), 'author-')
    insert.run(2048, 260, JSON.stringify(unrelated), 'other-')
    await owner.call('context.source', automatic, caller)
    await vi.advanceTimersByTimeAsync(1_000)
    const count = db.prepare('SELECT count(*) AS profiles, count(image) AS images FROM personal_people')
    expect(count.get()).toEqual({ profiles: 50, images: 8 })
    const latest = { ...read, limit: 1 }
    expect((await owner.call('context.history', latest, caller)).people?.[0]).toMatchObject({ senderId: 'author-260', avatarDataUrl })
    await vi.advanceTimersByTimeAsync(32 * 60_000)
    const requests = senderProfiles.mock.calls.map(call => call[1])
    expect(requests.every(ids => ids.length <= 8)).toBe(true)
    expect(requests.flat()).toHaveLength(260)
    expect(new Set(requests.flat()).size).toBe(260)
    expect(count.get()).toEqual({ profiles: 260, images: 260 })
    expect((await owner.call('context.history', latest, caller)).people?.[0]).toMatchObject({ senderId: 'author-260', avatarDataUrl })
    vi.setSystemTime(Date.now() + day)
    await vi.advanceTimersByTimeAsync(7 * 60_000)
    expect(senderProfiles).toHaveBeenCalledTimes(requests.length)
  } finally { db.close() }
})

it.each(['disabled', 'manual', 'metadata'] as const)('rejects an automatic response after a change to %s', async policy => {
  vi.useFakeTimers()
  const { owner, store, senderProfiles } = fixture([message(1)])
  const reply = Promise.withResolvers<void>()
  senderProfiles.mockImplementation(async () => {
    await reply.promise
    return [{ senderId: 'same', avatarDataUrl }]
  })
  await owner.call('context.source', automatic, caller)
  await vi.advanceTimersByTimeAsync(1000)
  expect(senderProfiles).toHaveBeenCalledOnce()
  expect((await owner.call('context.history', read, caller)).events).toHaveLength(1)
  store.sources.configure({ source, enabled: policy !== 'disabled', continuous: policy === 'metadata',
    retention: policy === 'metadata' ? 'metadata' : 'full' })
  store.sources.configure(automatic)
  reply.resolve()
  await vi.advanceTimersByTimeAsync(10)
  expect((await owner.call('context.history', read, caller)).people?.[0]).not.toHaveProperty('avatarDataUrl')
})

it.each(['offline-directory', 'metadata', 'quota'] as const)('keeps scheduled checks local under %s', async mode => {
  vi.useFakeTimers()
  const events = [{ ...message(8), senderName: 'Only a signature' }]
  const { owner, senderProfiles, channel, path } = fixture(events, mode === 'quota' ? 10_000_000 : undefined)
  if (mode === 'offline-directory') delete channel.senderProfiles
  await owner.call('context.source', { ...automatic, retention: mode === 'metadata' ? 'metadata' : 'full' }, caller)
  await vi.advanceTimersByTimeAsync(1000)
  const page = await owner.call('context.history', detailed, caller)
  expect(page.events).toHaveLength(1)
  if (mode === 'metadata') expect(page.people).toBeUndefined()
  else expect(page.people).toEqual([{ senderId: 'same', name: 'Only a signature', observedAt: 8 }])
  expect(senderProfiles).not.toHaveBeenCalled()
  const db = new DatabaseSync(path)
  try {
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='personal_people_sweeps'").get()).toBeUndefined()
  } finally { db.close() }
})

it('honors pre-upgrade check times and never replaces manual profile fields on an automatic refresh', async () => {
  vi.useFakeTimers()
  const events = [message(1)]
  const { owner, path, close, open, senderProfiles } = fixture(events)
  senderProfiles.mockResolvedValueOnce([{ senderId: 'same', name: 'Original', jobTitle: 'Writer', avatarDataUrl }])
  await owner.call('context.collect', { source }, caller)
  const original = (await owner.call('context.history', detailed, caller)).people
  close()
  const db = new DatabaseSync(path)
  try { db.exec('DROP TABLE personal_avatar_activity') } finally { db.close() }
  events.length = 0
  const first = Date.now()
  vi.setSystemTime(first + 2 * day)
  const restored = open().owner
  await restored.call('context.source', automatic, caller)
  await vi.advanceTimersByTimeAsync(1000)
  expect(senderProfiles).toHaveBeenCalledOnce()
  vi.setSystemTime(first + 15 * day)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(senderProfiles).toHaveBeenCalledTimes(2)
  expect((await restored.call('context.history', detailed, caller)).people).toEqual(original)
})

it('deduplicates authors and stores a thumbnail once; ordinary history and another account never receive it',async () => {
  const events = Array.from({length:20},(_,i) => message(i+1))
  const {owner,open,store,senderProfiles,close} = fixture(events)
  await owner.call('context.collect',{source},caller)
  expect(senderProfiles).toHaveBeenCalledTimes(1)
  expect(senderProfiles.mock.calls[0]?.[1]).toEqual(['same'])
  await owner.call('context.collect',{source},caller)
  const page = await owner.call('context.history',read,caller)
  expect(page.people).toEqual([{senderId:'same',name:'Ada',observedAt:expect.any(Number),avatarDataUrl}])
  expect(JSON.stringify(page.events)).not.toContain('Ada')
  expect(await owner.call('context.history',{source,bodies:true,recent:true},caller)).not.toHaveProperty('people')
  expect(() => parseUserContextResult('context.history',page,{source,bodies:true,recent:true})).toThrow()
  for (const people of [[{...page.people![0],senderId:'outsider'}], [...page.people!,...page.people!],
    [{...page.people![0],avatarDataUrl:'https://example.org/remote'}]])
    expect(() => parseUserContextResult('context.history',{...page,people},read)).toThrow()
  expect(senderProfiles).toHaveBeenCalledTimes(1)
  store.sources.configure({source:other,enabled:true,retention:'full'})
  senderProfiles.mockRejectedValueOnce(Error('permission'))
  await owner.call('context.collect',{source:other},caller)
  expect(JSON.stringify(await owner.call('context.history',{...read,source:other},caller))).not.toContain('Ada')
  close()
  expect((await open().owner.call('context.history',read,caller)).people).toEqual(page.people)
  expect(senderProfiles).toHaveBeenCalledTimes(2)
})

it('returns directory details only on detailed personal pages and keeps signatures across chats and restart', async () => {
  const events = [{ ...message(1), senderName: 'Signed here' }]
  const { owner, store, senderProfiles, close, open } = fixture(events)
  vi.spyOn(Date, 'now').mockReturnValue(Date.now())
  senderProfiles.mockResolvedValueOnce([{ senderId: 'same', name: ' Ada ', alternateName: ' Al ', jobTitle: ' Editor ', avatarDataUrl }])
  await owner.call('context.collect', { source }, caller)
  const original = { senderId: 'same', name: 'Ada', avatarDataUrl, observedAt: expect.any(Number) }
  const profile = { ...original, alternateName: 'Al', jobTitle: 'Editor' }
  const page = await owner.call('context.history', detailed, caller)
  expect(page.people).toEqual([profile])
  expect(page.events[0]).toMatchObject(events[0]!)
  expect(JSON.stringify(page.events)).not.toMatch(/Ada|Editor|alternateName/u)
  expect(store.people.read(source, events)).toEqual([original])
  expect((await owner.call('context.history', read, caller)).people).toEqual([original])
  expect((await owner.call('context.history', { ...read, rich:'styled' }, caller)).people).toEqual([original])
  const chat = { ...source, channelId: 'second' }
  for (const target of [chat, other, { ...source, adapterId: 'other' }]) {
    store.sources.configure({ source: target, enabled: true, retention: 'full' })
    store.append(store.sources.access(target), null, { cursor: 'prior', events: [message(2)], more: false })
    const result = await owner.call('context.history', { ...detailed, source: target }, caller)
    expect(result.people).toEqual(target === chat ? [profile] : [{ senderId: 'same', observedAt: 2 }])
  }
  const separate = { senderId: 'same', name: 'Alex', alternateName: 'Lex', jobTitle: 'Writer' }
  senderProfiles.mockResolvedValueOnce([separate])
  await owner.call('context.collect', { source: other }, caller)
  expect((await owner.call('context.history', { ...detailed, source: other }, caller)).people)
    .toEqual([{ ...separate, observedAt: page.people![0]!.observedAt }])
  close()
  expect((await open().owner.call('context.history', detailed, caller)).people).toEqual(page.people)
  expect(senderProfiles).toHaveBeenCalledTimes(2)
})

it('validates profile fields independently and keeps only confirmed authors and fields on disk', async () => {
  const limit = '名'.repeat(256)
  const events = ['first', 'second', 'third', 'fourth', 'last'].map((sender, index) => message(index + 1, sender))
  const { owner, senderProfiles, path } = fixture(events)
  const records = [
    { senderId: 'first', name: limit, alternateName: 'invalid\n', jobTitle: limit + 'x', email: 'private' },
    { senderId: 'second', name: 'bad\u0000', alternateName: limit, jobTitle: '  ', phone: 'private' },
    { senderId: 'third', name: limit + 'x', alternateName: limit + 'x', jobTitle: limit, token: 'private' },
    { senderId: 'first', alternateName: 'duplicate', jobTitle: 'duplicate' },
    { senderId: 'outside', alternateName: 'foreign', jobTitle: 'foreign' }
  ]
  senderProfiles.mockResolvedValueOnce(records)
  await owner.call('context.collect', { source }, caller)
  const page = await owner.call('context.history', detailed, caller)
  expect(page.people).toEqual([
    { senderId: 'last', observedAt: 5 }, { senderId: 'fourth', observedAt: 4 },
    { senderId: 'third', observedAt: expect.any(Number), jobTitle: limit },
    { senderId: 'second', observedAt: expect.any(Number), alternateName: limit },
    { senderId: 'first', observedAt: expect.any(Number), name: limit }
  ])
  const db = new DatabaseSync(path)
  try {
    const saved = db.prepare('SELECT * FROM personal_people_details').all()
    expect(JSON.stringify(saved)).not.toMatch(/private|duplicate|foreign|invalid/u)
    expect(db.prepare('SELECT count(DISTINCT sender) AS authors, count(*) AS entries FROM personal_people_details').get())
      .toMatchObject({ authors: saved.length, entries: saved.length })
  } finally { db.close() }
})

it('preserves confirmed fields through a later signature, a failed check and a partial directory change', async () => {
  const events = [{ ...message(1), senderName: 'Original' }]
  const { owner, senderProfiles } = fixture(events)
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  const profile = { senderId: 'same', name: 'Ada', alternateName: 'Al', jobTitle: 'Editor' }
  senderProfiles.mockResolvedValueOnce([profile]).mockRejectedValueOnce(Error('offline'))
    .mockResolvedValueOnce([{ senderId: 'same', name: ' ', alternateName: 'bad\n', jobTitle: 'Lead' }])
  await owner.call('context.collect', { source }, caller)
  events[0] = { ...message(now + 1), senderName: 'New signature' }
  clock.mockReturnValue(now + 310_000)
  await owner.call('context.collect', { source }, caller)
  const failed = await owner.call('context.history', detailed, caller)
  expect(failed.people).toEqual([{ ...profile, observedAt: now }])
  expect(failed.events.map(event => event.senderName)).toEqual(['New signature', 'Original'])
  clock.mockReturnValue(now + 620_000)
  await owner.call('context.collect', { source }, caller)
  expect((await owner.call('context.history', detailed, caller)).people)
    .toEqual([{ ...profile, observedAt: now + 620_000, jobTitle: 'Lead' }])
  expect(senderProfiles).toHaveBeenCalledTimes(3)
})

it('keeps learning local signatures when the directory confirms only an alias or role', async () => {
  const events = [{ ...message(1), senderName: 'First signature' }, message(2, 'peer')]
  const { owner, senderProfiles, store } = fixture(events)
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now)
  senderProfiles.mockResolvedValueOnce([
    { senderId: 'same', alternateName: 'Al' }, { senderId: 'peer', jobTitle: 'Writer' }
  ])
  await owner.call('context.collect', { source }, caller)
  const later = [{ ...message(now + 1), senderName: 'Ada' }, { ...message(now + 2, 'peer'), senderName: 'Maya' }]
  const chat = { ...source, channelId: 'second' }
  store.sources.configure({ source: chat, enabled: true, retention: 'full' })
  const saved = store.append(store.sources.access(chat), null, { cursor: 'next', events: later, more: false })
  await store.people.refresh(saved!, later, undefined)
  const page = await owner.call('context.history', detailed, caller)
  expect(page.events[1]?.senderName).toBe('First signature')
  expect(page.people).toEqual([
    { senderId: 'peer', name: 'Maya', jobTitle: 'Writer', observedAt: now + 2 },
    { senderId: 'same', name: 'Ada', alternateName: 'Al', observedAt: now + 1 }
  ])
  expect(senderProfiles).toHaveBeenCalledOnce()
})

it.each([{ alternateName: 'Al' }, { jobTitle: 'Editor' }, { avatarDataUrl }])(
  'orders signatures by message time across a partial directory observation %o', async fields => {
    const events = [{ ...message(100), senderName: 'Old' }]
    const { owner, senderProfiles, store, close, open } = fixture(events)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now())
    senderProfiles.mockResolvedValueOnce([{ senderId: 'same', ...fields }])
    await owner.call('context.collect', { source }, caller)
    expect((await owner.call('context.history', detailed, caller)).people?.[0]).toMatchObject({ name: 'Old', ...fields })

    events[0] = { ...message(200), senderName: 'New' }
    await owner.call('context.collect', { source }, caller)
    const page = await owner.call('context.history', detailed, caller)
    expect(page.people?.[0]).toMatchObject({ name: 'New', ...fields })
    expect(page.events.map(event => event.senderName)).toEqual(['New', 'Old'])

    const chat = { ...source, channelId: 'second' }
    store.sources.configure({ source: chat, enabled: true, retention: 'full' })
    events[0] = { ...message(150), senderName: 'Backfill' }
    await owner.call('context.collect', { source: chat }, caller)
    close()
    const restored = open().owner
    expect((await restored.call('context.history', { ...detailed, source: chat }, caller)).people).toEqual(page.people)
    expect((await restored.call('context.history', { ...read, source: chat }, caller)).people?.[0]?.name).toBe('New')
    expect(senderProfiles).toHaveBeenCalledOnce()
  }
)

it('keeps a directory observation intact when learning a signature without writable details', async () => {
  const events = [{ ...message(100), senderName: 'Old' }]
  const { owner, senderProfiles, path } = fixture(events)
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const profile = { senderId: 'same', alternateName: 'Al', jobTitle: 'Editor' }
  senderProfiles.mockResolvedValueOnce([profile])
  await owner.call('context.collect', { source }, caller)
  const db = new DatabaseSync(path)
  try {
    db.exec(`CREATE TRIGGER reject_detail BEFORE UPDATE ON personal_people_details
      BEGIN SELECT RAISE(ABORT,'unavailable'); END`)
    events[0] = { ...message(now + 1), senderName: 'New' }
    await owner.call('context.collect', { source }, caller)
    expect((await owner.call('context.history', detailed, caller)).people)
      .toEqual([{ ...profile, name: 'New', observedAt: now + 1 }])
    expect(senderProfiles).toHaveBeenCalledOnce()
  } finally { db.close() }
})

it('uses new signatures over a previously mixed cache even if the next directory reservation fails', async () => {
  const events = [{ ...message(100), senderName: 'Old' }]
  const { owner, senderProfiles, store, path } = fixture(events)
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  senderProfiles.mockResolvedValueOnce([{ senderId: 'same', alternateName: 'Al' }])
  await owner.call('context.collect', { source }, caller)
  const db = new DatabaseSync(path)
  try {
    expect(db.prepare('UPDATE personal_people SET name=? WHERE observed=?').run('Old', now).changes).toBe(1)
    expect(db.prepare('SELECT named,observed FROM personal_people_details').get()).toEqual({ named: 0, observed: now })
    db.exec(`CREATE TRIGGER reject_check BEFORE UPDATE OF checked ON personal_people
      BEGIN SELECT RAISE(ABORT,'unavailable'); END`)
    const chat = { ...source, channelId: 'second' }
    store.sources.configure({ source: chat, enabled: true, retention: 'full' })
    clock.mockReturnValue(now + 310_000)
    events[0] = { ...message(200), senderName: 'New' }
    expect((await owner.call('context.collect', { source: chat }, caller)).page?.written).toBe(1)
    expect((await owner.call('context.history', read, caller)).people)
      .toEqual([{ senderId: 'same', name: 'New', observedAt: now }])
    expect(senderProfiles).toHaveBeenCalledOnce()
  } finally { db.close() }
})

it('does not attach a superseded response or join details to another base observation', async () => {
  const { owner, senderProfiles, path } = fixture([message(1)])
  let release!: () => void
  const first = new Promise<void>(resolve => { release = resolve })
  senderProfiles.mockImplementationOnce(async () => {
    await first
    return [{ senderId: 'same', alternateName: 'Late', jobTitle: 'Late' }]
  }).mockResolvedValueOnce([{ senderId: 'same', name: 'Ada', alternateName: 'Al', jobTitle: 'Editor' }])
  await owner.call('context.collect', { source }, caller)
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 310_000)
  await owner.call('context.collect', { source }, caller)
  release()
  await nextTurn()
  expect((await owner.call('context.history', detailed, caller)).people?.[0])
    .toMatchObject({ name: 'Ada', alternateName: 'Al', jobTitle: 'Editor' })
  const db = new DatabaseSync(path)
  try {
    db.prepare('UPDATE personal_people_details SET alternate_name=?,job_title=?').run('invalid\n', 'x'.repeat(257))
    expect((await owner.call('context.history', detailed, caller)).people)
      .toEqual([{ senderId: 'same', observedAt: expect.any(Number), name: 'Ada' }])
    db.exec("UPDATE personal_people_details SET alternate_name='Al', job_title='Editor'")
    db.exec("UPDATE personal_people SET name='Changed', observed=42")
    expect((await owner.call('context.history', detailed, caller)).people)
      .toEqual([{ senderId: 'same', observedAt: 42, name: 'Changed' }])
  } finally { db.close() }
})

it('keeps the previous observation and healthy peers when only a supplemental write fails', async () => {
  const { owner, path, senderProfiles, open, close } = fixture([message(1), message(2, 'peer')])
  const original = { senderId: 'same', name: 'Ada', alternateName: 'Al', jobTitle: 'Editor' }
  const updated = { senderId: 'peer', alternateName: 'May', jobTitle: 'Lead' }
  senderProfiles.mockResolvedValueOnce([original]).mockResolvedValueOnce([{ senderId: 'same', jobTitle: 'Rejected' }, updated])
  await owner.call('context.collect', { source }, caller)
  const previous = (await owner.call('context.history', detailed, caller)).people?.[1]
  expect(previous).toMatchObject(original)
  const db = new DatabaseSync(path)
  try {
    db.exec(`CREATE TRIGGER reject_detail BEFORE UPDATE ON personal_people_details
      WHEN NEW.sender='same' BEGIN SELECT RAISE(ABORT,'unavailable'); END`)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 310_000)
    expect((await owner.call('context.collect', { source }, caller)).page?.written).toBe(0)
    await nextTurn()
    close()
    expect((await open().owner.call('context.history', detailed, caller)).people)
      .toEqual([{ ...updated, observedAt: expect.any(Number) }, previous])
  } finally { db.close() }
})

it('keeps names and images available with a missing or unusable optional table', async () => {
  const { owner, senderProfiles, path, close, open } = fixture([message(1)])
  senderProfiles.mockResolvedValueOnce([{ senderId: 'same', name: 'Ada', alternateName: 'Al', jobTitle: 'Editor', avatarDataUrl }])
  await owner.call('context.collect', { source }, caller)
  close()
  const db = new DatabaseSync(path)
  try {
    db.exec('DROP TABLE personal_people_details')
    const restored = open()
    const expected = { senderId: 'same', observedAt: expect.any(Number), name: 'Ada', avatarDataUrl }
    expect((await restored.owner.call('context.history', detailed, caller)).people).toEqual([expected])
    db.exec('CREATE TABLE personal_people_details (unavailable TEXT)')
    expect((await restored.owner.call('context.history', detailed, caller)).people).toEqual([expected])
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 15 * day)
    senderProfiles.mockResolvedValueOnce([{ senderId: 'same', name: 'Updated', jobTitle: 'Writer' }])
    await restored.owner.call('context.collect', { source }, caller)
    expect((await restored.owner.call('context.history', detailed, caller)).people).toEqual([{ ...expected, name: 'Updated' }])
  } finally { db.close() }
})

it('bounds profile reads and retained details to relevant senders and avoids rewriting a cached batch', async () => {
  const events = Array.from({ length: 20 }, (_, index) => ({ ...message(index + 1), senderName: 'Signed' }))
  const { owner, senderProfiles, path } = fixture(events)
  const profile = { senderId: 'same', name: 'Ada', alternateName: 'Al', jobTitle: 'Editor' }
  senderProfiles.mockResolvedValueOnce([profile]).mockResolvedValueOnce([{ ...profile, jobTitle: 'Lead' }])
  await owner.call('context.collect', { source }, caller)
  const db = new DatabaseSync(path)
  try {
    const account = JSON.stringify([source.adapterId, source.accountId])
    const bytes = db.prepare(`SELECT count(*) AS entries, sum(length(CAST(alternate_name || job_title AS BLOB))) AS bytes
      FROM personal_people_details WHERE account=? AND sender=?`)
    expect(bytes.get(account, 'same')).toEqual({ entries: 1, bytes: 8 })
    expect(db.prepare('SELECT sender,name,sent FROM personal_signatures').all())
      .toEqual([{ sender: 'same', name: 'Signed', sent: 20 }])
    db.exec(`CREATE TABLE detail_changes (sender TEXT);
      CREATE TRIGGER count_signature_update AFTER UPDATE ON personal_signatures BEGIN
        INSERT INTO detail_changes VALUES (NEW.sender); END;
      CREATE TRIGGER count_detail_update AFTER UPDATE ON personal_people_details BEGIN
        INSERT INTO detail_changes VALUES (NEW.sender); END;
      CREATE TRIGGER count_detail_insert AFTER INSERT ON personal_people_details BEGIN
        INSERT INTO detail_changes VALUES (NEW.sender); END`)
    async function sample() {
      const rows = vi.spyOn(StatementSync.prototype, 'all')
      const reads = vi.spyOn(StatementSync.prototype, 'get')
      const writes = vi.spyOn(StatementSync.prototype, 'run')
      const page = await owner.call('context.history', { ...detailed, limit: 20 }, caller)
      const cost = { rows: rows.mock.results.map(result => result.value.length), reads: reads.mock.calls.length,
        writes: writes.mock.calls.length }
      rows.mockRestore()
      reads.mockRestore()
      writes.mockRestore()
      expect(page.people).toEqual([{ ...profile, observedAt: expect.any(Number) }])
      expect(cost.writes).toBe(0)
      return cost
    }
    const baseline = await sample()
    db.prepare(`WITH RECURSIVE authors(number) AS (VALUES (1) UNION ALL SELECT number+1 FROM authors WHERE number<2048)
      INSERT INTO personal_people(account,sender,observed) SELECT ?, 'other-' || number, number FROM authors`).run(account)
    db.prepare(`INSERT INTO personal_people_details(account,sender,observed,alternate_name,job_title)
      SELECT account,sender,observed,'Other','Other' FROM personal_people WHERE account=? AND sender!='same'`).run(account)
    db.prepare(`INSERT INTO personal_signatures(account,sender,name,sent)
      SELECT account,sender,'Other',observed FROM personal_people WHERE account=? AND sender!='same'`).run(account)
    expect(await sample()).toEqual(baseline)
    db.exec('DELETE FROM detail_changes')
    expect((await owner.call('context.collect', { source }, caller)).page?.written).toBe(0)
    expect(senderProfiles).toHaveBeenCalledOnce()
    expect(db.prepare('SELECT * FROM detail_changes').all()).toEqual([])
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 310_000)
    await owner.call('context.collect', { source }, caller)
    expect(senderProfiles.mock.calls.map(call => call[1])).toEqual([['same'], ['same']])
    expect(db.prepare('SELECT * FROM detail_changes').all()).toEqual([{ sender: 'same' }])
    expect(bytes.get(account, 'same')).toEqual({ entries: 1, bytes: 6 })
    expect((await owner.call('context.history', detailed, caller)).people?.[0]?.jobTitle).toBe('Lead')
  } finally { db.close() }
})

it('repairs a missing manual name independently without refetching a fresh photo', async () => {
  vi.useFakeTimers()
  const {owner,senderProfiles} = fixture([message(1)])
  senderProfiles.mockResolvedValueOnce([{senderId:'same',avatarDataUrl}])
    .mockResolvedValueOnce([{senderId:'same',name:'Tara'}])
  await owner.call('context.collect',{source},caller)
  await vi.advanceTimersByTimeAsync(299_999)
  await owner.call('context.collect',{source},caller)
  expect(senderProfiles).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  await owner.call('context.collect',{source},caller)
  expect(senderProfiles.mock.calls[1]?.[4]).toEqual({skipAvatarFor:['same']})
  expect((await owner.call('context.history',read,caller)).people?.[0]).toMatchObject({name:'Tara',avatarDataUrl})
  await vi.advanceTimersByTimeAsync(300_000)
  await owner.call('context.collect',{source},caller)
  expect(senderProfiles).toHaveBeenCalledTimes(2)
})

it('drains a manual page in paced distinct batches and never walks unrelated saved authors', async () => {
  vi.useFakeTimers()
  const events = Array.from({length:20},(_,i) => message(i+1,'writer'+i))
  const {owner,store,senderProfiles} = fixture([...events, message(25,'writer0')])
  store.append(store.sources.access(source),null,{cursor:'old',events:[message(50,'unrelated')],more:false})
  await owner.call('context.collect',{source},caller)
  await vi.advanceTimersByTimeAsync(2_999)
  expect(senderProfiles).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(3_001)
  const ids = senderProfiles.mock.calls.map(call => call[1])
  expect(ids.map(batch=>batch.length)).toEqual([8,8,4])
  expect(ids.flat().sort()).toEqual(events.map(event=>event.senderId).sort())
  await vi.advanceTimersByTimeAsync(5_000)
  expect(senderProfiles).toHaveBeenCalledTimes(3)
})

it('limits external profile work per page and does not follow invalid or unrelated images',async () => {
  const {owner,senderProfiles} = fixture(Array.from({length:50},(_,i) => message(i+1,'actor'+i)))
  senderProfiles.mockImplementationOnce(async (_,ids) => [
    {senderId:'outside',name:'wrong'},
    {senderId:ids[0]!,name:'OK',avatarDataUrl:'https://example.org/no'},
    {senderId:ids[1]!,avatarDataUrl:'data:image/png;base64,AAAA'}
  ])
  expect((await owner.call('context.collect',{source},caller)).page?.written).toBe(50)
  expect(senderProfiles).toHaveBeenCalledTimes(1)
  expect(senderProfiles.mock.calls[0]?.[1]).toHaveLength(8)
  const page = await owner.call('context.history',{...read,limit:20},caller)
  expect(page.people?.length).toBe(20)
  expect(JSON.stringify(page)).not.toMatch(/wrong|data:image|example.org/u)
})

it('never looks up withholding, deleted and document authors or spends an explicit quota on profiles', async () => {
  const events = [message(1),{...message(2,'gone'),deleted:true as const,text:''},
    {...message(3,'doc'),kind:'document' as const,text:''}]
  const {owner,store,senderProfiles} = fixture(events)
  store.sources.configure({source,enabled:true,retention:'metadata'})
  await owner.call('context.collect',{source},caller)
  expect(await owner.call('context.history',read,caller)).not.toHaveProperty('people')
  expect(senderProfiles).not.toHaveBeenCalled()
  store.sources.configure({source,enabled:true,retention:'full'})
  await owner.call('context.collect',{source},caller)
  expect(senderProfiles.mock.calls[0]?.[1]).toEqual(['same'])
  const limited = fixture(events,10_000_000)
  await limited.owner.call('context.collect',{source},caller)
  expect(limited.senderProfiles).not.toHaveBeenCalled()
})

it('fills older archives on an empty personal check and ignores data arriving after the source is disabled',async () => {
  const events = [message(19)]
  const {owner,store,senderProfiles,path} = fixture(events)
  await owner.call('context.collect',{source},caller)
  const db = new DatabaseSync(path)
  try { db.exec('DROP TABLE personal_people') } finally { db.close() }
  events.length = 0
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  senderProfiles.mockImplementationOnce(async () => {
    await delayed
    return [{senderId:'same',name:'late',avatarDataUrl}]
  })
  expect((await owner.call('context.history',read,caller)).people).toEqual([{ senderId:'same', observedAt:19 }])
  await owner.call('context.collect',{source},caller)
  expect(senderProfiles).toHaveBeenCalledTimes(2)
  store.sources.configure({source,enabled:false,retention:'full'})
  store.sources.configure({source,enabled:true,retention:'full'})
  release()
  await nextTurn()
  expect(JSON.stringify(await owner.call('context.history',read,caller))).not.toContain('late')
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+310_000)
  await owner.call('context.collect',{source},caller)
  expect((await owner.call('context.history',read,caller)).people?.[0]?.avatarDataUrl).toEqual(avatarDataUrl)
})

it('uses only observed same-account profiles for withdrawn authors and projected mentions without collecting them', async () => {
  const events: ContextSignal[] = [{...message(1),text:'retired body',resources:['retired file']},message(2,'peer')]
  const {owner,store,channel,senderProfiles} = fixture(events)
  channel.structuredParts = true
  channel.messageParts = event => {
    const entry = event.mentionLabels?.[0]
    if (entry) return [{kind:'text',text:'@'+entry.name,style:{role:'mention',...(entry.senderId && {mentionId:entry.senderId})}}]
  }
  const expanded = {...read,rich:'structured',presentation:'identified'} as const
  await owner.call('context.collect',{source},caller)
  await vi.waitFor(async () => expect((await owner.call('context.history',expanded,caller)).people?.[0]).toMatchObject({avatarDataUrl}))
  const withdrawn = {...message(1),text:'',deleted:true as const,updatedAt:10}
  const mention = {...message(3,'other'),text:'token',mentions:['peer'],mentionLabels:[{key:'token',name:'Alias'}]}
  events.splice(0,2, withdrawn, mention)
  await owner.call('context.collect',{source},caller)
  const view = () => owner.call('context.history',{...expanded,limit:1},caller)
  expect((await view()).events[0]?.parts).toEqual([{kind:'text',text:'@Alias',style:{role:'mention'}}])
  events.splice(0,2,{...mention,mentionLabels:[{key:'token',name:'Alias',senderId:'peer'}]})
  await owner.call('context.collect',{source},caller)
  const current = await view()
  const hit = current.events[0]!
  expect(hit.parts).toEqual([{kind:'text',text:'@Alias',style:{role:'mention',mentionId:'peer'}}])
  expect(current.people).toContainEqual(expect.objectContaining({senderId:'peer',avatarDataUrl}))
  const full = {source,sequence:hit.sequence,rich:'structured'} as const
  expect((await owner.call('context.item',{...full,presentation:'identified'},caller)).parts).toEqual(hit.parts)
  const old = await owner.call('context.history',{...expanded,limit:1,presentation:'expanded'},caller)
  expect(old.people?.map(p=>p.senderId)).toEqual(['other'])
  expect(old.events[0]?.parts).toEqual([{kind:'text',text:'@Alias',style:{role:'mention'}}])
  for (const presentation of [true,'expanded'] as const)
    expect((await owner.call('context.item',{...full,presentation},caller)).parts).toEqual(old.events[0]?.parts)
  expect(hit).not.toHaveProperty('mentionLabels')
  const page = await owner.call('context.history',expanded,caller)
  expect(page.people).toContainEqual(expect.objectContaining({senderId:'same',name:'Ada',avatarDataUrl}))
  expect(page.events.at(-1)).toMatchObject({deleted:true,text:''})
  expect(JSON.stringify(page)).not.toContain('retired')
  expect(senderProfiles.mock.calls.flatMap(args=>args[1]).filter(id=>id==='same'||id==='peer').sort()).toEqual(['peer','same'])
  const chat = {...source,channelId:'elsewhere'}
  for (const target of [chat,other]) {
    store.sources.configure({source:target,enabled:true,retention:'full'})
    store.append(store.sources.access(target),null,{cursor:'one',more:false,events:[withdrawn,{...withdrawn,id:'unknown',senderId:'new'}]})
    const local = await owner.call('context.history',{...expanded,source:target},caller)
    expect(local.people).toEqual(target === chat ? [{senderId:'same',name:'Ada',avatarDataUrl,observedAt:expect.any(Number)}] : undefined)
    expect(await owner.call('context.history',{...expanded,presentation:'expanded',source:target},caller)).not.toHaveProperty('people')
  }
  store.sources.configure({source:chat,enabled:true,retention:'metadata'})
  expect(await owner.call('context.history',{...expanded,source:chat},caller)).not.toHaveProperty('people')
  store.sources.configure({source,enabled:false,retention:'full'})
  store.sources.configure({source,enabled:true,retention:'full'})
  expect((await view()).events[0]?.parts).toEqual([{kind:'text',text:'@Alias',style:{role:'mention'}}])
})

it('reuses observed names across chats on the same account without rewriting old messages or storing bare IDs', async () => {
  const events = [message(1)]
  const { owner, store, path, channel } = fixture(events)
  delete channel.senderProfiles
  await owner.call('context.collect', { source }, caller)
  const db = new DatabaseSync(path)
  try {
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='personal_people'").get()).toBeUndefined()
  } finally { db.close() }

  const chat = { ...source, channelId: 'second' }
  store.sources.configure({ source: chat, enabled: true, retention: 'full' })
  events[0] = { ...message(2), senderName: 'Maya' }
  await owner.call('context.collect', { source: chat }, caller)
  const page = await owner.call('context.history', read, caller)
  expect(page.people).toEqual([{ senderId: 'same', observedAt: 2, name: 'Maya' }])
  expect(page.events[0]).not.toHaveProperty('senderName')
})

it('evicts old thumbnails above the cache budget without dropping people or messages', async () => {
  const events = [message(1, 'first')]
  const { owner, path, close, open } = fixture(events)
  await owner.call('context.collect', { source }, caller)
  const db = new DatabaseSync(path)
  try {
    // Fill the remaining slots with older images without issuing 4095 provider reads.
    db.prepare(`WITH RECURSIVE older(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM older WHERE i<4095)
      INSERT INTO personal_people(account,sender,name,observed,image,checked)
      SELECT 'archive','old-' || i,'Old',i,?,i FROM older`).run(avatarDataUrl)
    events[0] = message(2, 'second')
    db.exec(`CREATE TRIGGER reject_trim BEFORE UPDATE OF image ON personal_people
      WHEN NEW.image IS NULL BEGIN SELECT RAISE(ABORT,'busy'); END`)
    await owner.call('context.collect', { source }, caller)
    await nextTurn()
    close()
    expect(db.prepare('SELECT count(*) AS profiles,count(image) AS images FROM personal_people').get())
      .toEqual({ profiles: 4097, images: 4096 })
    db.exec('DROP TRIGGER reject_trim')
    const retry = open()
    const local = await retry.owner.call('context.history', read, caller)
    expect(local.people?.map(person => person.avatarDataUrl)).toEqual([undefined, avatarDataUrl])
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 310_000)
    expect((await retry.owner.call('context.collect', { source }, caller)).page?.written).toBe(0)
    await nextTurn()
    expect(db.prepare('SELECT count(*) AS profiles,count(image) AS images FROM personal_people').get())
      .toEqual({ profiles: 4097, images: 3968 })
    const page = await retry.owner.call('context.history', read, caller)
    expect(page.events).toHaveLength(2)
    expect(page.people?.map(person => person.avatarDataUrl)).toEqual([avatarDataUrl, avatarDataUrl])
  } finally { db.close() }
})

it('does not block message writes when contacts hang and discards waiting work on Host close', async () => {
  const events = [message(1)]
  const { owner, senderProfiles, close } = fixture(events)
  senderProfiles.mockImplementation(() => new Promise(() => {}))
  const replies = []
  for (let i = 1; i <= 4; i++) {
    events[0] = { ...message(i, 'writer' + i), senderName: 'Local ' + i }
    replies.push((await owner.call('context.collect', { source }, caller)).page?.written)
  }
  expect(replies).toEqual([1, 1, 1, 1])
  expect(senderProfiles).toHaveBeenCalledTimes(2)
  const signals = senderProfiles.mock.calls.map(args => args[3])
  expect(signals.map(signal => signal.aborted)).toEqual([false, false])
  const page = await owner.call('context.history', read, caller)
  expect(page.people?.map(person => person.name)).toContain('Local 4')
  close()
  expect(signals.map(signal => signal.aborted)).toEqual([true, true])
  await nextTurn()
  expect(senderProfiles).toHaveBeenCalledTimes(2)
})

it('keeps a committed page eligible after the one-shot RPC closes and ordinary collection advances', async () => {
  const events = [message(1)]
  const { owner, senderProfiles } = fixture(events)
  const rpc = new AbortController()
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  senderProfiles.mockImplementationOnce(async (_, ids, current, signal) => {
    await delayed
    signal.throwIfAborted()
    await current()
    return ids.map(senderId => ({ senderId, name: 'Fetched', avatarDataUrl }))
  })
  const response = await owner.call('context.collect', { source }, {
    signal: rpc.signal, assertCurrent: async () => rpc.signal.throwIfAborted()
  })
  expect(response.page?.written).toBe(1)
  rpc.abort()
  events[0] = message(2)
  await owner.call('context.collect', { source }, caller)
  expect(senderProfiles).toHaveBeenCalledTimes(1)
  release()
  await nextTurn()
  expect((await owner.call('context.history', read, caller)).people?.[0]).toMatchObject({ name:'Fetched', avatarDataUrl })
})

it('never fills a dated, continued backfill or topic from unrelated recent authors', async () => {
  const events = [{ ...message(10), threadId: 'topic' }]
  const { owner, channel, senderProfiles } = fixture(events, undefined, ['account', 'history', 'topic-history', 'range'])
  delete channel.senderProfiles
  channel.openWindow = (_source, _cursor, range) => range ? 'range' : 'latest'
  await owner.call('context.collect', { source }, caller)
  channel.senderProfiles = senderProfiles
  channel.collect = async (_, cursor) => ({ cursor: cursor + '-next', more: cursor === 'range', events: [] })
  channel.collectTopic = async () => ({ cursor: 'done', more: false, events: [] })
  const first = await owner.call('context.collect', { source, range: { from: 100, to: 200 } }, caller)
  expect(first.more).toBe(true)
  const last = await owner.call('context.collect', { source }, caller)
  expect(last.more).toBe(false)
  const topic = await owner.call('context.collect', { source, topic: { anchor: 1 }, expectedRevision: last.revision }, caller)
  expect(topic.topicPage?.received).toBe(0)
  expect(senderProfiles).not.toHaveBeenCalled()
  await owner.call('context.collect', { source }, caller)
  expect(senderProfiles).toHaveBeenCalledTimes(1)
})

it('publishes one late profile refresh for the original source after commit, reusable on reopen', async () => {
  const { owner, senderProfiles, open, close } = fixture([message(1,'a'),message(2,'b')])
  const delayed = Promise.withResolvers<void>()
  senderProfiles.mockImplementationOnce(async (_, ids, current) => {
    await delayed.promise
    await current()
    return ids.map(senderId => ({senderId,avatarDataUrl,name:'Confirmed'}))
  })
  const receipt = await owner.call('context.collect',{source},caller)
  const before = await owner.call('context.history',read,caller)
  expect(before.people?.every(row => !row.avatarDataUrl)).toBe(true)
  const changed = vi.fn()
  const dispose = owner.watch(changed, () => {}, new AbortController().signal)
  delayed.resolve()
  await nextTurn()
  expect(changed.mock.calls).toEqual([[{kind:'collection',source}]])
  dispose()
  expect((await owner.call('context.sources',{source},caller)).sources[0]?.revision).toBe(receipt.revision)
  const after = await owner.call('context.history',read,caller)
  expect(after.events).toEqual(before.events)
  expect(after.people?.map(row => row.avatarDataUrl)).toEqual([avatarDataUrl,avatarDataUrl])
  close()
  expect(await open().owner.call('context.history',read,caller)).toEqual(after)
  expect(senderProfiles).toHaveBeenCalledOnce()
})

it.each(['invalid','revoked'])('ignores a late %s profile response without publishing a second collection', async mode => {
  const { owner, senderProfiles, store } = fixture([message(1)])
  const delayed = Promise.withResolvers<void>()
  senderProfiles.mockImplementationOnce(async () => {
    await delayed.promise
    return [{senderId:'same', avatarDataUrl: mode === 'invalid' ? 'https://external.invalid/picture' : avatarDataUrl}]
  })
  await owner.call('context.collect',{source},caller)
  if (mode === 'revoked') {
    store.sources.configure({source,enabled:false,retention:'full'})
    store.sources.configure({source,enabled:true,retention:'full'})
  }
  const changed = vi.fn()
  const dispose = owner.watch(changed, () => {}, new AbortController().signal)
  delayed.resolve()
  await nextTurn()
  dispose()
  expect(senderProfiles).toHaveBeenCalledOnce()
  expect(changed).not.toHaveBeenCalled()
  expect((await owner.call('context.history',read,caller)).people?.[0]).not.toHaveProperty('avatarDataUrl')
})

it('looks up the confirmed author of a shared original on a personal reread without querying changed identities', async () => {
  const events = [message(1,'first'),message(2,'second')]
  const { owner, store, senderProfiles } = fixture(events)
  const target = {spaceId:'space',zoneId:'home',expectedResource:{hostId:'local',workspaceId:'motes',workspacePath:'/homes'}}
  const grant = {subscriptionId:'shared',source,target,userId:'local'} as const
  store.grant(grant,'identity')
  store.append(store.get(grant.subscriptionId).subscription,null,{events,cursor:'live',more:false})
  events[1] = message(2,'different')
  await owner.call('context.collect',{source},caller)
  await nextTurn()
  expect(senderProfiles.mock.calls.map(args=>args[1])).toEqual([['first']])
  const page = await owner.call('context.history',read,caller)
  expect(page.people?.find(row=>row.senderId==='first')).toMatchObject({ avatarDataUrl })
  expect(page.people?.find(row=>row.senderId==='second')).not.toHaveProperty('avatarDataUrl')
})

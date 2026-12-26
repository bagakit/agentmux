import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ContextSignal, UserContextChannel } from '@agentmux/core'
import { ContextMux } from '../src/context/amux/index.js'
import { ContextStore } from '../src/context/store.js'

const source = { adapterId: 'test', accountId: 'person', channelId: 'room' }
const settings = { source, enabled: true, continuous: true, retention: 'full' } as const
const user = { assertCurrent: async () => {} }
const event = (id: string, threadId?: string, at = 1000): ContextSignal =>
  ({ id, senderId: 'writer', kind: 'text', text: id, at, ...(threadId && { threadId }) })
const page = (cursor: string, more: boolean, ...events: ContextSignal[]) => ({ cursor, more, events })
const hour = 3_600_000
const cleanup: (() => void)[] = []
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0).reverse()) close()
})

function fixture(unsupported = false) {
  vi.useFakeTimers()
  const directory = mkdtempSync(join(tmpdir(), 'context-auto-topic-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'context.sqlite')
  const collect = vi.fn<UserContextChannel['collect']>(async (_, cursor) => page((cursor ?? '') + 'x',false))
  const collectTopic = vi.fn<NonNullable<UserContextChannel['collectTopic']>>(async () => page('done',false))
  const channel: UserContextChannel = {
    adapterId: source.adapterId, account: async () => source.accountId, collect, collectTopic,
    capabilities: unsupported ? ['history'] : ['account', 'history', 'scheduled-history', 'on-demand', 'topic-history']
  }
  function open(quota?: number) {
    const store = new ContextStore(path,quota)
    const owner = new ContextMux({ path, channels: [channel], profile: vi.fn(), authorize: vi.fn() },store)
    const close = () => owner.close()
    cleanup.push(() => { if (!store.signal.aborted) close() })
    const ids = async () => (await owner.call('context.history', {source,recent:true,limit:20},user)).events.map(item => item.id)
    return { store, owner, close, ids }
  }
  return { ...open(), open, collect, collectTopic, channel, path }
}

it('discovers saved native threads on an empty automatic page, resumes a page after reopening, and suppresses its own replies', async () => {
  const f = fixture()
  await f.owner.call('context.source', { ...settings, continuous: false },user)
  f.collect.mockResolvedValueOnce(page('regular',false, event('first','topic'), event('second','topic'),
    { ...event('quoted'), parentId:'root' }, { ...event('gone','deleted'), deleted:true, text:'' }))
  const manual = await f.owner.call('context.collect',{ source },user)
  const topic = { source, topic: { anchor: 1 }, expectedRevision: manual.revision }
  f.collectTopic.mockResolvedValueOnce(page('manual',true))
    .mockResolvedValueOnce(page('automatic',true,event('reply','topic')))
    .mockResolvedValueOnce(page('end',false,event('tail','topic')))
  await f.owner.call('context.collect',topic,user)
  await f.owner.call('context.source', settings,user)
  await vi.advanceTimersByTimeAsync(1100)
  expect(f.collectTopic.mock.calls.map(call => call[2])).toEqual([null,null])
  expect(await f.ids()).toContain('reply')
  f.close()
  const restored = f.open()
  await vi.advanceTimersByTimeAsync(125_000)
  expect(await restored.ids()).toContain('tail')
  expect(f.collectTopic.mock.calls.map(call => call[2])).toEqual([null,null,'automatic'])
  expect(f.collect.mock.calls.map(call => call[1])).toEqual([null,'regular','regularx','regularxx'])
  const saved = restored.store.sources.info(source)
  await restored.owner.call('context.collect',{ ...topic, expectedRevision: saved.revision },user)
  expect(f.collectTopic.mock.calls.at(-1)?.[2]).toBe('manual')
})

it('discovers a later thread attribute on an unchanged sequence and refreshes on new activity, never on duplicate pages', async () => {
  const f = fixture()
  f.collect.mockResolvedValueOnce(page('a',false,event('old')))
    .mockResolvedValueOnce(page('b',false,event('old','topic')))
    .mockResolvedValueOnce(page('c',false,event('old','topic')))
    .mockResolvedValueOnce(page('d',false,event('recent','topic')))
  await f.owner.call('context.source',settings,user)
  await vi.advanceTimersByTimeAsync(61_100)
  expect(f.collectTopic.mock.calls.map(call => call[1].id)).toEqual(['old'])
  await vi.advanceTimersByTimeAsync(120_000)
  expect(f.collectTopic.mock.calls.map(call => call[1].id)).toEqual(['old','recent'])
})

it('keeps an in-flight topic valid across a concurrent ordinary page and rejects an unrelated thread', async () => {
  const f = fixture()
  f.collect.mockResolvedValueOnce(page('one',false,event('anchor','thread')))
  f.collectTopic.mockImplementationOnce(async (_,anchor,_cursor,current) => {
    await current()
    f.collect.mockResolvedValueOnce(page('later',false,event('later','new')))
    await f.owner.call('context.collect',{source},user)
    await current()
    return page('next',true,event('first',anchor.threadId))
  }).mockResolvedValueOnce(page('invalid',false,event('bad','foreign')))
    .mockResolvedValueOnce(page('new',false,event('healthy','new')))
    .mockResolvedValueOnce(page('end',false,event('last','thread')))
  await f.owner.call('context.source',settings,user)
  await vi.advanceTimersByTimeAsync(125_000)
  expect(f.collectTopic.mock.calls.map(call => [call[1].threadId,call[2]])).toEqual([
    ['thread',null],['thread','next'],['new',null]
  ])
  const ids = await f.ids()
  expect(ids).toEqual(expect.arrayContaining(['healthy','first']))
  expect(ids).not.toContain('bad')
  expect(f.store.sources.info(source).issue).toBeNull()
  f.close()
  const restored = f.open()
  vi.setSystemTime(Date.now() + hour)
  await vi.advanceTimersByTimeAsync(2000)
  expect(f.collectTopic.mock.calls.at(-1)?.[2]).toBe('next')
  expect(await restored.ids()).toContain('last')
})

it.each(['stop','permission','close'])('rejects late background results on %s even if the adapter ignores cancellation', async reason => {
  const f = fixture()
  f.collect.mockResolvedValueOnce(page('one',false,event('anchor','thread')))
  let resume!: () => void
  f.collectTopic.mockImplementationOnce(async () => {
    await new Promise<void>(resolve => { resume = resolve })
    return page('end',false,event('late','thread'))
  })
  await f.owner.call('context.source',settings,user)
  await vi.advanceTimersByTimeAsync(1200)
  const signal = f.collectTopic.mock.calls[0]?.[4]
  expect(signal?.aborted).toBe(false)
  const sibling = f.open()
  if (reason === 'close') f.close()
  else if (reason === 'stop') await f.owner.call('context.source',{...settings,continuous:false},user)
  else {
    await sibling.owner.call('context.source',{...settings,retention:'metadata'},user)
    await sibling.owner.call('context.source',settings,user)
  }
  if (reason !== 'permission') expect(signal?.aborted).toBe(true)
  resume()
  await vi.advanceTimersByTimeAsync(10)
  expect(await sibling.ids()).toEqual(['anchor'])
})

it.each(['unsupported','metadata','on-demand','quota'])('never performs background topic requests for %s', async reason => {
  const f = fixture(reason === 'unsupported')
  f.channel.recheckTopics = vi.fn(async () => [])
  f.collect.mockResolvedValueOnce(page('one',false,event('anchor','thread'),event('plain')))
  await f.owner.call('context.source',{...settings,continuous:reason !== 'on-demand',
    retention:reason === 'metadata' ? 'metadata' : 'full'},user)
  if (reason === 'on-demand' || reason === 'quota') await f.owner.call('context.collect',{source},user)
  if (reason === 'quota') {
    f.close()
    f.open(1)
  }
  await vi.advanceTimersByTimeAsync(120_000)
  expect(f.collectTopic).not.toHaveBeenCalled()
  expect(f.channel.recheckTopics).not.toHaveBeenCalled()
})

it('rechecks later topics from a private original, retaining sequence, body and regular progress across reopening', async () => {
  const f = fixture()
  const original = event('root',undefined,Date.now())
  const probe = vi.fn<NonNullable<UserContextChannel['recheckTopics']>>(async () => [])
  f.channel.recheckTopics = probe
  f.collect.mockResolvedValueOnce(page('saved',false,original,event('other','existing'),
    {...event('gone'),deleted:true,text:''}))
  await f.owner.call('context.source',settings,user)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(probe.mock.calls.map(call => call[1])).toEqual([[{id:'root', senderId:'writer', at:original.at}]])
  expect(f.collectTopic.mock.calls.map(call => call[1].id)).toEqual(['other'])
  f.close()
  const restored = f.open()
  probe.mockResolvedValueOnce([{id:'root',threadId:'new'}])
  f.collectTopic.mockResolvedValueOnce(page('more',true,event('reply','new')))
    .mockResolvedValueOnce(page('final',false,event('tail','new')))
  await vi.advanceTimersByTimeAsync(4 * 60_000)
  expect(probe).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(13 * 60_000)
  expect(probe).toHaveBeenCalledTimes(2)
  expect(f.collectTopic.mock.calls.slice(1).map(call => [call[1].threadId,call[2]])).toEqual([['new',null],['new','more']])
  const { events } = await restored.owner.call('context.history',{source,recent:true,bodies:true},user)
  expect(events.find(row=>row.id==='root')).toMatchObject({ ...original, sequence:1, threadId:'new' })
  expect(await restored.ids()).toEqual(expect.arrayContaining(['reply','tail']))
  expect(f.collect.mock.calls.slice(1).map(call => call[1])).toEqual(
    f.collect.mock.calls.slice(1).map((_,index) => 'saved' + 'x'.repeat(index)))
})

it.each(['stop','restore','deleted','timeout'])('discards a late topic discovery after %s', async reason => {
  const f = fixture()
  const original = event('saved', undefined, Date.now())
  f.collect.mockResolvedValueOnce(page('saved',false,original))
  let finish!: () => void
  f.channel.recheckTopics = vi.fn(async () => {
    await new Promise<void>(resolve => { finish = resolve })
    return [{id:'saved',threadId:'late'}]
  })
  await f.owner.call('context.source',settings,user)
  await vi.advanceTimersByTimeAsync(4000)
  expect(f.channel.recheckTopics).toHaveBeenCalledOnce()
  if (reason === 'stop') await f.owner.call('context.source',{...settings,continuous:false},user)
  else if (reason === 'restore') {
    const sibling = f.open()
    await sibling.owner.call('context.source',{...settings,retention:'metadata'},user)
    await sibling.owner.call('context.source',settings,user)
    sibling.close()
  } else if (reason === 'deleted') {
    f.collect.mockResolvedValueOnce(page('delete',false,{...original,deleted:true,text:''}))
    await f.owner.call('context.collect',{source},user)
  } else await vi.advanceTimersByTimeAsync(35_000)
  finish()
  await vi.advanceTimersByTimeAsync(2500)
  expect(f.collectTopic).not.toHaveBeenCalled()
  const { events } = await f.owner.call('context.history',{source,recent:true,bodies:true},user)
  expect(events[0]?.threadId).toBeUndefined()
  if (reason === 'deleted') expect(events[0]?.deleted).toBe(true)
})

it('rechecks later topics with a bounded recent window and a persistent, rate-limited archive walk', async () => {
  const f = fixture()
  const origin = Date.now()
  const other = {...source, accountId:'sibling'}
  for (const chat of [other,source]) {
    f.store.sources.configure({...settings,source:chat,continuous:chat === source})
    const access = f.store.sources.access(chat)
    let cursor: string | null = null
    for (let i=0; i<12; i++) {
      const rows = Array.from({length:50},(_,j) =>
        event(chat.accountId + '-' + (i * 50 + j),undefined,i ? 1000 : origin - j))
      f.store.append(access,cursor,page(String(i),false,...rows))
      cursor = String(i)
    }
  }
  const probe = vi.fn<NonNullable<UserContextChannel['recheckTopics']>>(async () => [])
  f.channel.recheckTopics = probe
  probe.mockRejectedValueOnce(Object.assign(Error('limited'), {retryAt: origin + hour}))
  await vi.advanceTimersByTimeAsync(12_000)
  const ids = (i:number) => probe.mock.calls[i]?.[1].map(item=>item.id)
  const near = Array.from({length:10},(_,i) => 'person-' + i)
  const older = (end:number) => Array.from({length:10},(_,i) => 'person-' + (end - i))
  expect(ids(0)).toEqual([...near,...older(599)])
  f.close()
  const restored = f.open()
  vi.setSystemTime(origin + hour / 2)
  const parse = JSON.parse
  let decoded = 0
  vi.spyOn(JSON,'parse').mockImplementation((value:string) => {
    if (value.includes('person-') || value.includes('sibling-')) decoded++
    return parse(value)
  })
  await vi.advanceTimersByTimeAsync(65_000)
  expect(probe).toHaveBeenCalledOnce()
  expect(decoded).toBe(0)
  vi.setSystemTime(origin + hour)
  await vi.advanceTimersByTimeAsync(65_000)
  expect(decoded).toBe(20)
  expect(ids(1)).toEqual(ids(0))
  restored.close()
  f.open()
  vi.setSystemTime(origin + 2 * hour)
  await vi.advanceTimersByTimeAsync(65_000)
  expect(ids(2)).toEqual([...near,...older(589)])
  expect(decoded).toBe(40)
  expect(probe).toHaveBeenCalledTimes(3)
})

it('rechecks later topics only for private rows and rolls back evidence outside the requested set', async () => {
  const f = fixture()
  const target = {spaceId:'space',zoneId:'home',expectedResource:{hostId:'local',workspaceId:'motes',workspacePath:'/homes'}}
  const grant = {subscriptionId:'shared',source,target,userId:'local'} as const
  f.store.grant(grant,'identity')
  const sub = f.store.get(grant.subscriptionId).subscription
  f.store.append(sub,null,page('live',false,event('shared')))
  f.collect.mockResolvedValueOnce(page('saved',false,event('private'),event('shared'),event('second')))
  f.channel.recheckTopics = vi.fn(async () => [{id:'private',threadId:'ok'},{id:'shared',threadId:'foreign'}])
  await f.owner.call('context.source',settings,user)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(vi.mocked(f.channel.recheckTopics).mock.calls[0]?.[1].map(item=>item.id)).toEqual(['second','private'])
  expect(f.collectTopic).not.toHaveBeenCalled()
  const {events} = await f.owner.call('context.history',{source,recent:true,bodies:true},user)
  expect(events.map(row=>row.id).sort()).toEqual(['private','second','shared'])
  expect(events.every(row=>!row.threadId)).toBe(true)
})

it('bounds discovery by local sequence, ignores unrelated archives and performs no replay writes at rest', () => {
  const f = fixture()
  const other = { ...source, channelId: 'other' }
  for (const chat of [other,source]) {
    f.store.sources.configure({ ...settings,source:chat })
    const access = f.store.sources.access(chat)
    let cursor: string | null = null
    for (let i = 0; i < (chat === source ? 2 : 20); i++) {
      const events = Array.from({ length: 50 }, (_,j) => event('cost-' + chat.channelId + '-' + (i * 50 + j)))
      f.store.append(access,cursor,page(String(i),false,...events))
      cursor = String(i)
    }
  }
  const generation = f.store.sources.access(source).generation
  const next = () => f.store.nextScheduledTopic(source,generation,new Set())
  const parse = JSON.parse
  let decoded = 0
  vi.spyOn(JSON,'parse').mockImplementation((value: string) => {
    if (value.includes('cost-')) decoded++
    return parse(value)
  })
  expect(next().more).toBe(true)
  expect(decoded).toBe(64)
  expect(next().more).toBe(false)
  expect(decoded).toBe(100)
  const reader = new DatabaseSync(f.path,{ readOnly:true })
  try {
    const version = () => reader.prepare('PRAGMA data_version').get()?.data_version
    const before = version()
    expect(next().more).toBe(false)
    expect(decoded).toBe(100)
    expect(version()).toBe(before)
  } finally { reader.close() }
})

it('refreshes an old root on recent replies, never immediately reconsuming its imports', async () => {
  const f = fixture()
  const now = Date.now()
  f.collect.mockResolvedValueOnce(page('a',false,event('old','topic')))
  f.collectTopic.mockResolvedValueOnce(page('done',false,event('today','topic',now)))
  await f.owner.call('context.source',settings,user)
  await vi.advanceTimersByTimeAsync(180_000)
  expect(f.collectTopic).toHaveBeenCalledOnce()
  vi.setSystemTime(now + hour)
  await vi.advanceTimersByTimeAsync(65_000)
  expect(f.collectTopic).toHaveBeenCalledTimes(2)
})

it('notices an ordinary message committed while reading a topic, even when the response itself adds a reply', async () => {
  const f = fixture()
  f.collect.mockResolvedValueOnce(page('one',false,event('anchor','thread')))
  f.collectTopic.mockImplementationOnce(async () => {
    f.collect.mockResolvedValueOnce(page('later',false,event('later','thread')))
    await f.owner.call('context.collect',{source},user)
    return page('done',false,event('earlier','thread'))
  }).mockResolvedValueOnce(page('done',false,event('caught-up','thread')))
  await f.owner.call('context.source',settings,user)
  await vi.advanceTimersByTimeAsync(65_000)
  expect(f.collectTopic).toHaveBeenCalledTimes(2)
  expect(await f.ids()).toContain('caught-up')
})

it('honors a connector retry deadline across topics and reopen without delaying the primary source', async () => {
  const f = fixture()
  const retryAt = Date.now() + 2 * hour
  f.collect.mockResolvedValueOnce(page('one',false,event('anchor','one'),event('other','two')))
  f.collectTopic.mockRejectedValueOnce(Object.assign(Error('rate limited'),{ retryAt }))
  await f.owner.call('context.source',settings,user)
  await vi.advanceTimersByTimeAsync(65_000)
  expect(f.collectTopic).toHaveBeenCalledOnce()
  f.close()
  f.open()
  vi.setSystemTime(retryAt - 2 * 60_000)
  await vi.advanceTimersByTimeAsync(65_000)
  expect(f.collectTopic).toHaveBeenCalledOnce()
  expect(f.collect.mock.calls.length).toBeGreaterThan(2)
  await vi.advanceTimersByTimeAsync(65_000)
  expect(f.collectTopic).toHaveBeenCalledTimes(3)
})

it('resumes a topic with a replacement anchor when the previous anchor was withdrawn', async () => {
  const f = fixture()
  f.collect.mockResolvedValueOnce(page('one',false,event('first','thread'),event('second','thread')))
  f.collectTopic.mockResolvedValueOnce(page('pending',true,{ ...event('second','thread'),deleted:true,text:'' }))
    .mockResolvedValueOnce(page('end',false,event('resumed','thread')))
  await f.owner.call('context.source',settings,user)
  await vi.advanceTimersByTimeAsync(5000)
  expect(f.collectTopic.mock.calls.map(call => [call[1].id,call[2]])).toEqual([['second',null],['first','pending']])
  expect(await f.ids()).toContain('resumed')
})

it('keeps a manual in-place thread discovery through restart without rescanning unrelated originals', async () => {
  const f = fixture()
  await f.owner.call('context.source',settings,user)
  const access = f.store.sources.access(source)
  f.store.append(access,null,page('first',false,event('first')))
  let cursor = 'first'
  for (let n = 0; n < 12; n++) {
    const originals = Array.from({length:50}, (_,i) => event('unchanged-' + n + '-' + i))
    f.store.append(access,cursor,page(String(n),false,...originals))
    cursor = String(n)
  }
  await vi.advanceTimersByTimeAsync(16_000)
  expect(f.collectTopic).not.toHaveBeenCalled()
  const parse = JSON.parse
  let unrelated = 0
  vi.spyOn(JSON,'parse').mockImplementation((value: string) => {
    if (value.includes('unchanged-')) unrelated++
    return parse(value)
  })
  f.collect.mockResolvedValueOnce(page('richer',false,event('first','topic')))
  expect((await f.owner.call('context.collect',{source},user)).page?.written).toBe(1)
  expect(f.collectTopic).not.toHaveBeenCalled()
  f.close()
  f.collectTopic.mockResolvedValueOnce(page('done',false,event('reply','topic')))
  const restored = f.open()
  await vi.advanceTimersByTimeAsync(125_000)
  expect(f.collectTopic.mock.calls.map(call => call[1])).toEqual([{ id:'first', threadId:'topic' }])
  expect(unrelated).toBe(0)
  expect(await restored.ids()).toContain('reply')
})

it('retains the enriched original and primary cursor when optional thread indexing fails', async () => {
  const f = fixture()
  f.collect.mockResolvedValueOnce(page('first',false,event('first')))
    .mockResolvedValueOnce(page('richer',false,event('first','topic')))
  await f.owner.call('context.source',settings,user)
  await vi.advanceTimersByTimeAsync(2_000)
  const db = new DatabaseSync(f.path)
  try {
    db.exec(`CREATE TRIGGER fail_topic_marker BEFORE INSERT ON personal_topic_checks
      BEGIN SELECT RAISE(ABORT,'unavailable'); END`)
    const receipt = await f.owner.call('context.collect',{source},user)
    expect(receipt.page?.written).toBe(1)
    expect(f.store.sources.checkpoint(source).cursor).toBe('richer')
    const history = await f.owner.call('context.history',{source,recent:true,bodies:true,rich:true},user)
    expect(history.events[0]).toMatchObject({ sequence:1, id:'first', threadId:'topic' })
  } finally { db.close() }
})

it('does not initialize an automatic queue when enriching a manual source', async () => {
  const f = fixture()
  await f.owner.call('context.source',{...settings,continuous:false},user)
  f.collect.mockResolvedValueOnce(page('one',false,event('first')))
    .mockResolvedValueOnce(page('two',false,event('first','topic')))
  await f.owner.call('context.collect',{source},user)
  await f.owner.call('context.collect',{source},user)
  const db = new DatabaseSync(f.path,{readOnly:true})
  try {
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name IN ('personal_topic_scan','personal_topic_checks')").all())
      .toHaveLength(0)
  } finally { db.close() }
  await f.owner.call('context.source',settings,user)
  await vi.advanceTimersByTimeAsync(2000)
  expect(f.collectTopic).toHaveBeenCalledOnce()
})

it('resumes saved topic work across reopening even while primary collection fails', async () => {
  const f = fixture()
  f.collect.mockResolvedValueOnce(page('main',false,event('anchor','thread')))
    .mockRejectedValue(new Error('Primary unavailable'))
  f.collectTopic.mockResolvedValueOnce(page('next-replies',true,event('head','thread')))
    .mockResolvedValueOnce(page('end',false,event('tail','thread')))
  await f.owner.call('context.source',settings,user)
  await vi.advanceTimersByTimeAsync(1100)
  expect(f.collectTopic).toHaveBeenCalledOnce()
  f.close()
  const restored = f.open()
  await vi.advanceTimersByTimeAsync(61_000)
  expect(f.collect.mock.calls.map(call => call[1])).toEqual([null,'main'])
  expect(f.collectTopic.mock.calls.map(call => call[2])).toEqual([null,'next-replies'])
  expect(await restored.ids()).toContain('tail')
  expect(restored.store.sources.info(source).issue).toBeTruthy()
})

it('moves past a topic which ignores the deadline and does not publish its late result', async () => {
  const f = fixture()
  f.collect.mockResolvedValueOnce(page('main',false,event('a','first'),event('b','second')))
  let release!: () => void
  f.collectTopic.mockImplementationOnce(async () => {
    await new Promise<void>(resolve => { release = resolve })
    return page('stale',false,event('late','first'))
  }).mockResolvedValueOnce(page('ok',false,event('fresh','second')))
  await f.owner.call('context.source',settings,user)
  await vi.advanceTimersByTimeAsync(31_500)
  expect(f.collectTopic).toHaveBeenCalledOnce()
  expect(f.collectTopic.mock.calls[0]![4]?.aborted).toBe(true)
  await vi.advanceTimersByTimeAsync(1000)
  expect(f.collectTopic.mock.calls.map(call => call[1].threadId)).toEqual(['first','second'])
  release()
  await vi.advanceTimersByTimeAsync(0)
  expect(await f.ids()).toContain('fresh')
  expect(await f.ids()).not.toContain('late')
})

import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { parseUserContextResult, type ContextSignal, type UserContextChannel } from '@agentmux/core'
import { ContextMux } from '../src/context/amux/index.js'
import { ContextStore } from '../src/context/store.js'

const source = { adapterId:'fixture', accountId:'account', channelId:'chat' }
const other = { ...source, accountId:'other' }
const caller = { assertCurrent:async () => {} }
const read = { source, rich:true, recent:true, bodies:true, order:'sent' } as const
const avatarDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const message = (id: number, senderId = 'same'): ContextSignal => ({
  kind:'text', text:'hello', senderId, at:id, id:String(id)
})
const cleanup = new Set<() => void>()
afterEach(() => {
  vi.restoreAllMocks()
  for (const action of [...cleanup].reverse()) action()
  cleanup.clear()
})

function fixture(events: ContextSignal[], quota?: number) {
  const dir = mkdtempSync(join(tmpdir(),'context-people-'))
  cleanup.add(() => rmSync(dir,{recursive:true,force:true}))
  const path = join(dir,'context.sqlite')
  const senderProfiles = vi.fn<NonNullable<UserContextChannel['senderProfiles']>>(async (_source, ids, current) => {
    await current()
    return ids.map(senderId => ({senderId,avatarDataUrl,name:'Ada'}))
  })
  const channel: UserContextChannel = {
    adapterId:source.adapterId, account:async () => source.accountId, senderProfiles,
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
  senderProfiles.mockImplementationOnce(async () => {
    store.sources.configure({source,enabled:false,retention:'full'})
    return [{senderId:'same',name:'late',avatarDataUrl}]
  })
  expect((await owner.call('context.history',read,caller)).people).toEqual([{ senderId:'same', observedAt:19 }])
  await expect(owner.call('context.collect',{source},caller)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(senderProfiles).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(await owner.call('context.history',read,caller))).not.toContain('late')
  store.sources.configure({source,enabled:true,retention:'full'})
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+310_000)
  await owner.call('context.collect',{source},caller)
  expect((await owner.call('context.history',read,caller)).people?.[0]?.avatarDataUrl).toEqual(avatarDataUrl)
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
  const { owner, path } = fixture(events)
  await owner.call('context.collect', { source }, caller)
  const db = new DatabaseSync(path)
  try {
    // Fill the remaining slots with older images without issuing 255 provider reads.
    db.prepare(`WITH RECURSIVE older(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM older WHERE i<255)
      INSERT INTO personal_people(account,sender,name,observed,image,checked)
      SELECT 'archive','old-' || i,'Old',i,?,i FROM older`).run(avatarDataUrl)
    events[0] = message(2, 'second')
    await owner.call('context.collect', { source }, caller)
    expect(db.prepare('SELECT count(*) AS profiles,count(image) AS images FROM personal_people').get())
      .toEqual({ profiles: 257, images: 256 })
    const page = await owner.call('context.history', read, caller)
    expect(page.events).toHaveLength(2)
    expect(page.people?.map(person => person.avatarDataUrl)).toEqual([avatarDataUrl, avatarDataUrl])
  } finally { db.close() }
})

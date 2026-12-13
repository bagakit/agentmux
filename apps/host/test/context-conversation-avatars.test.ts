import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { parseUserContextResult, type UserContextChannel } from '@agentmux/core'
import { ContextMux } from '../src/context/amux/index.js'
import { ContextStore } from '../src/context/store.js'

const source = {adapterId:'synthetic',accountId:'original',channelId:'room'}
const caller = { assertCurrent:async () => {} }
const avatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const cleanup: (()=>void)[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0).reverse()) close()
})

function setup(observe: NonNullable<UserContextChannel['conversationAvatar']> = async () => avatar, quota?: number) {
  const dir = mkdtempSync(join(tmpdir(),'amux-avatars-'))
  cleanup.push(() => rmSync(dir,{recursive:true,force:true}))
  const path = join(dir,'context.sqlite')
  const conversationAvatar = vi.fn(observe)
  const channel: UserContextChannel = {
    adapterId:source.adapterId, account:async () => source.accountId, conversationAvatar,
    async collect(_,cursor,current) {
      await current()
      return { cursor:(cursor ?? '') + 'x',more:false,events:[{kind:'text',id:'message',senderId:'sender',at:1,text:'body'}] }
    }
  }
  function open() {
    const store = new ContextStore(path,quota)
    const owner = new ContextMux({path,channels:[channel],authorize:vi.fn(),profile:vi.fn()},store)
    let closed = false
    function close() {
      if (!closed) owner.close()
      closed = true
    }
    cleanup.push(close)
    const previews = () => owner.call('context.sources',{previews:true},caller)
    const collect = () => owner.call('context.collect',{source},caller)
    return {store,owner,previews,collect,close}
  }
  const fixture = open()
  fixture.store.sources.configure({source,enabled:true,retention:'full'})
  return { ...fixture, conversationAvatar, channel, open, path }
}

it('only requests conversation artwork after a confirmed page, without throttling the retry', async () => {
  const { channel, collect, conversationAvatar, previews } = setup()
  vi.spyOn(channel, 'collect').mockRejectedValueOnce(Error('no page'))
  expect((await collect()).issue).toBeTruthy()
  expect(conversationAvatar).not.toHaveBeenCalled()
  expect((await collect()).page?.written).toBe(1)
  expect(conversationAvatar).toHaveBeenCalledOnce()
  expect((await previews()).sources[0]?.avatarDataUrl).toBe(avatar)
})

it('cancels outstanding artwork on Host close and retains only the committed message', async () => {
  const started = Promise.withResolvers<AbortSignal>()
  const image = Promise.withResolvers<string>()
  const { close, open, collect } = setup(async (_, current, signal) => {
    await current()
    started.resolve(signal)
    return image.promise
  })
  const check = collect()
  const signal = await started.promise
  expect(signal.aborted).toBe(false)
  close()
  image.resolve(avatar)
  expect((await check).page?.written).toBe(1)
  expect(signal.aborted).toBe(true)
  const page = (await open().previews()).sources[0]!
  expect(page.latest?.text).toBe('body')
  expect(page).not.toHaveProperty('avatarDataUrl')
})

it('hydrates pre-existing sources only on explicit collection and never sends an image to another account or Mote', async () => {
  const { owner,store,open,collect,previews,conversationAvatar,close } = setup()
  const other = { ...source,accountId:'other' }
  store.sources.configure({source:other,enabled:true,retention:'full'})
  expect((await previews()).sources.some(v => v.avatarDataUrl)).toBe(false)
  expect(conversationAvatar).not.toHaveBeenCalled()
  const receipt = await collect()
  expect(receipt).not.toHaveProperty('avatarDataUrl')
  expect((await owner.call('context.sources',{},caller)).sources.some(v=>v.avatarDataUrl)).toBe(false)
  const single = await owner.call('context.sources',{source,previews:true},caller)
  expect(await owner.call('context.sources',{source,previews:true,order:'sent'},caller)).toEqual(single)
  expect(single.sources).toMatchObject([{avatarDataUrl:avatar,revision:receipt.revision,latest:{text:'body'}}])
  expect((await previews()).sources.find(v => v.source.accountId === other.accountId)).not.toHaveProperty('avatarDataUrl')
  expect(() => parseUserContextResult('context.sources',single,{})).toThrow()
  for (const invalid of ['https://cdn.invalid/avatar','data:image/svg+xml;base64,AAAA','data:image/png;base64,'+'A'.repeat(16_384)]) {
    const row = {...single.sources[0],avatarDataUrl:invalid}
    expect(()=>parseUserContextResult('context.sources',{sources:[row],next:null},{previews:true})).toThrow()
  }
  await expect(owner.call('context.sources',{previews:true},{...caller,agent:{hostId:'local',agentSessionId:'agent'}}))
    .rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  close()
  const reopened = open()
  expect((await reopened.previews()).sources.find(v=>v.source.accountId===source.accountId)?.avatarDataUrl).toBe(avatar)
  await reopened.collect()
  expect(conversationAvatar).toHaveBeenCalledOnce()
})

it.each(['quota','rejection','wire URL','invalid image','changed source','timeout'])(
  'keeps the committed message when the thumbnail is unavailable due to %s', async reason => {
    const timeout = new AbortController()
    if (reason==='timeout') vi.spyOn(AbortSignal,'timeout').mockReturnValue(timeout.signal)
    const { store,previews,collect,conversationAvatar } = setup(async () => {
      if (reason==='rejection') throw Error('unavailable')
      if (reason==='wire URL') return 'https://cdn.invalid/private'
      if (reason==='invalid image') return 'data:image/png;base64,AAAA'
      if (reason==='timeout') {
        queueMicrotask(()=>timeout.abort())
        return new Promise<string>(() => {})
      }
      if (reason==='changed source') store.sources.configure({source,enabled:false,retention:'full'})
      return avatar
    },reason==='quota' ? 2**26 : undefined)
    await collect()
    const row = (await previews()).sources[0]!
    expect(row).not.toHaveProperty('avatarDataUrl')
    expect(row.latest?.text).toBe('body')
    if (reason !== 'changed source') await collect()
    expect(conversationAvatar).toHaveBeenCalledTimes(reason==='quota' ? 0 : 1)
  })

it('bounds the page payload and retains only the latest 256 entries, without dropping messages',async () => {
  // Bounded static JPEG with a padding segment, one 1x1 frame and a final marker.
  const data = Buffer.concat([Buffer.from([255,216,255,224,46,226]),Buffer.alloc(12_000),Buffer.from([255,192,0,8,8,0,1,0,1,0,255,217])])
  const image = 'data:image/jpeg;base64,' + data.toString('base64')
  const { owner,store,previews,path,open,close } = setup(async () => image)
  for (let index=0; index<=256; index++) {
    const item = index===0 ? source : {...source,channelId:'room-' + index}
    if (index) store.sources.configure({source:item,enabled:true,retention:'full'})
    await owner.call('context.collect',{source:item},caller)
  }
  expect(store.avatars.read(source,16_384)).toBeUndefined()
  const page = await previews()
  expect(page.sources).toHaveLength(50)
  expect(page.sources.every(v=>v.latest?.text==='body')).toBe(true)
  expect(page.sources.filter(v=>v.avatarDataUrl)).toHaveLength(16)
  const inflated = {...page,sources:page.sources.map(row=>({...row,avatarDataUrl:image}))}
  expect(()=>parseUserContextResult('context.sources',inflated,{previews:true})).toThrow()

  const db = new DatabaseSync(path)
  try {
    db.exec("CREATE TRIGGER reject_trim BEFORE DELETE ON personal_avatars BEGIN SELECT RAISE(ABORT,'busy'); END")
    const next = { ...source, channelId: 'new' }
    store.sources.configure({ source: next, enabled: true, retention: 'full' })
    expect((await owner.call('context.collect', { source: next }, caller)).page?.written).toBe(1)
    close()
    expect(db.prepare('SELECT count(*) AS n FROM personal_avatars').get()?.n).toBe(256)
    db.exec('DROP TRIGGER reject_trim')
    const retry = open()
    expect(retry.store.avatars.read(next, 16_384)).toBeUndefined()
    expect((await retry.owner.call('context.collect', { source: next }, caller)).page?.written).toBe(0)
    expect(retry.store.avatars.read(next, 16_384)).toBe(image)
    expect(db.prepare('SELECT count(*) AS n FROM personal_avatars').get()?.n).toBe(256)
  } finally { db.close() }
})

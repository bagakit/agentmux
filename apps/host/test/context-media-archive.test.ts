import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { downloadContextResource, type ContextSignal, type UserContextChannel } from '@agentmux/core'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ContextMux } from '../src/context/amux/index.js'
import { ContextStore } from '../src/context/store.js'

const source = {adapterId:'fixture',accountId:'original',channelId:'local'}
const user = {assertCurrent:async () => {}}
const policy = {source,enabled:true,retention:'full'} as const
const MB = 1024 * 1024
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const status = (mux:ContextMux) => mux.call('context.media-archive',{source},user)
const update = (mux:ContextMux,expectedRevision:number,enabled:boolean,quotaBytes=12*MB) =>
  mux.call('context.media-archive',{source,update:{expectedRevision,enabled,quotaBytes}},user)
const note = (id:string, resources?:string[]):ContextSignal =>
  ({id,senderId:'person',kind:'post',at:15,text:id,...(resources && {resources})})

function fixture(quota?:number) {
  const root = mkdtempSync(join(tmpdir(),'context-media-'))
  const path = join(root,'context.sqlite')
  let mux:ContextMux|undefined
  let store:ContextStore
  let next:ContextSignal[] = []
  const reads:string[] = []
  const channel:UserContextChannel = {
    adapterId:'fixture',account:async()=>source.accountId,
    collect:vi.fn(async (_source,cursor) => ({cursor:(cursor ?? '')+'x',more:true,events:next})),
    messageParts: event => event.resources?.map(resourceId => ({
      kind:resourceId==='movie'?'video':resourceId==='file'?'file':'image',resourceId
    })),
    async *streamResource(_source,_event,key,current) {
      reads.push(key)
      if (key==='failed') throw new Error('private detail')
      if (key==='movie') {
        for (let i=0;i<36;i++) { await current(); yield Buffer.alloc(MB/4,i) }
      } else yield png
    },
    resource:vi.fn(async () => { throw new Error('Offline') })
  }
  onTestFinished(() => { mux?.close(); rmSync(root,{recursive:true,force:true}) })
  function open() {
    mux?.close()
    store = new ContextStore(path,quota)
    return mux = new ContextMux({path,channels:[channel],authorize:vi.fn(),profile:vi.fn()},store)
  }
  async function collect(events:ContextSignal[]) {
    next = events
    const saved = await mux!.call('context.collect',{source},user)
    expect(saved.page?.written).toBe(events.length)
    return saved
  }
  const list = () => mux!.call('context.sources',{source,includeCapabilities:true,acceptCapabilities:['media-archive']},user)
  return {open,reads,channel,collect,list,interrupt:()=>store.changes.close(),schedule:(events:ContextSignal[])=>{ next = events }}
}

it('archives old originals and new saved versions across Host reopen, never replaying collection', async () => {
  const f = fixture()
  let mux = f.open()
  await mux.call('context.source',policy,user)
  await f.collect([note('old',['photo','movie','file'])])
  await f.collect(Array.from({length:50},(_,i)=>note('old'+i)))
  await f.collect(Array.from({length:20},(_,i)=>note('old-extra'+i)))
  const before = await f.list()
  expect(before.sources[0]?.capabilities).toContain('media-archive')
  expect((await mux.call('context.sources',{source,includeCapabilities:true},user)).sources[0]?.capabilities).not.toContain('media-archive')
  expect(await status(mux)).toMatchObject({revision:0,state:'off',count:0})
  await expect(mux.call('context.media-archive',{source,update:{enabled:true,quotaBytes:MB,expectedRevision:0}},
    {...user,agent:{hostId:'h',agentSessionId:'a'}})).rejects.toThrow()
  expect(f.reads).toEqual([])
  expect(await update(mux,0,true)).toMatchObject({state:'running',revision:1})
  await expect(update(mux,0,false)).rejects.toThrow()
  await vi.waitFor(async () => expect(await status(mux)).toMatchObject({
    state:'idle',count:2,usedBytes:9*MB+png.length
  }),{timeout:10000})
  expect(await f.list()).toEqual(before)
  expect(f.channel.collect).toHaveBeenCalledTimes(3)
  expect(f.reads).toEqual(['photo','movie'])
  mux = f.open()
  await f.collect([note('later',['photo2'])])
  await vi.waitFor(async()=>expect(await status(mux)).toMatchObject({state:'idle',count:3}),{timeout:8000})
  await mux.call('context.media-archive',{source,rescan:true},user)
  await vi.waitFor(async()=>expect(await status(mux)).toMatchObject({state:'idle',count:3}),{timeout:8000})
  expect((await update(mux,2,false)).state).toBe('off')
  mux = f.open()
  const ref = {source,sequence:1}
  const preview = await mux.call('context.resource',{...ref,resourceId:'photo',purpose:'preview'},user)
  expect(preview.base64).toBe(png.toString('base64'))
  let offset = 0
  await downloadContextResource({...ref,resourceId:'movie'},request=>mux.call('context.resource',request,user),
    async bytes => {
      expect(bytes.byteLength).toBeLessThanOrEqual(MB/4)
      expect(Buffer.from(bytes).equals(Buffer.alloc(bytes.byteLength,Math.floor(offset/(MB/4))))).toBe(true)
      offset+=bytes.byteLength
    })
  expect(offset).toBe(9*MB)
  expect(f.channel.resource).not.toHaveBeenCalled()
  expect(f.reads).toEqual(['photo','movie','photo2'])
  await f.collect([note('off',['skip'])])
  await wait(80)
  expect((await status(mux)).count).toBe(3)
  expect(f.reads).not.toContain('skip')
},30000)

it('pauses at a per-source quota, keeps prior files, resumes when raised and revokes access on withdrawal', async () => {
  const f = fixture()
  const mux = f.open()
  await mux.call('context.source',policy,user)
  await f.collect([note('old',['photo','movie'])])
  await update(mux,0,true,MB)
  await vi.waitFor(async()=>expect(await status(mux)).toMatchObject({state:'full',count:1,usedBytes:png.length}),{timeout:8000})
  await f.collect([note('new',['next'])])
  await update(mux,1,true)
  await vi.waitFor(async()=>expect(await status(mux)).toMatchObject({state:'idle',count:3}),{timeout:10000})
  expect(f.reads.filter(key=>key==='photo')).toHaveLength(1)
  await f.collect([{...note('old'),text:'',deleted:true,updatedAt:30}])
  await expect(mux.call('context.resource',{source,sequence:1,resourceId:'photo'},user)).rejects.toThrow()
  expect((await status(mux)).count).toBe(1)
  await mux.call('context.source',{...policy,retention:'metadata'},user)
  expect(await status(mux)).toMatchObject({state:'off',count:0})
  await expect(update(mux,3,true)).rejects.toThrow()
},25000)

it('reports a missing image and continues with the next one without exposing provider details', async () => {
  const f=fixture()
  const mux=f.open()
  await mux.call('context.source',policy,user)
  await f.collect([note('old',['failed','success'])])
  await update(mux,0,true)
  await vi.waitFor(async()=>expect(await status(mux)).toMatchObject({state:'error',count:1}),{timeout:6000})
  expect((await status(mux)).issue).not.toContain('private detail')
  expect(f.reads).toEqual(['failed','success'])
})

it('does not grant a second storage budget when the Host has a fixed context quota',async()=>{
  const f=fixture(8*MB)
  const mux=f.open()
  await mux.call('context.source',policy,user)
  expect((await f.list()).sources[0]?.capabilities).not.toContain('media-archive')
  await expect(update(mux,0,true)).rejects.toThrow()
  expect(f.reads).toEqual([])
})

it('reconciles after a lost notification and watches subsequent pages without re-downloading', async () => {
  const f = fixture()
  const mux = f.open()
  await mux.call('context.source',policy,user)
  await update(mux,0,true)
  await vi.waitFor(async()=>expect((await status(mux)).state).toBe('idle'))
  f.interrupt()
  await f.collect([note('gap',['first'])])
  await vi.waitFor(async()=>expect((await status(mux)).count).toBe(1),{timeout:4000})
  await f.collect([note('live',['second'])])
  await vi.waitFor(async()=>expect((await status(mux)).count).toBe(2),{timeout:4000})
  expect(f.reads).toEqual(['first','second'])
})

it('keeps scheduled thumbnail reads healthy while the archive is paused at quota',async()=>{
  const f=fixture()
  const mux=f.open()
  await mux.call('context.source',policy,user)
  await f.collect([note('big',['movie'])])
  await update(mux,0,true,MB)
  await vi.waitFor(async()=>expect((await status(mux)).state).toBe('full'),{timeout:6000})
  f.schedule([note('fresh',['thumb'])])
  await mux.call('context.source',{...policy,continuous:true},user)
  await vi.waitFor(()=>expect(f.channel.resource).toHaveBeenCalledWith(source,expect.anything(),'thumb',
    expect.any(Function),expect.any(AbortSignal)),{timeout:6000})
  expect(f.reads).toEqual(['movie'])
},12000)

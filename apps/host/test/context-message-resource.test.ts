import { DatabaseSync } from 'node:sqlite'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { PersonalImagePreviews } from '../src/context/human/image-previews.js'
import { sourceKey } from '../src/context/human/sources.js'
import { it, expect, vi } from 'vitest'
import { type UserContextChannel } from '@agentmux/core'
import { ContextMux } from '../src/context/amux/index.js'

const source = { adapterId:'test', accountId:'owner', channelId:'channel' }
const user = { assertCurrent: async () => {} }

it.each(['withdrawal', 'shutdown'])('discards a pending image on %s', async reason => {
  const started = Promise.withResolvers<AbortSignal | undefined>()
  const held = Promise.withResolvers<Buffer>()
  const message = { id:'id', at:10, kind:'image' as const, senderId:'person', text:'' }
  const channel: UserContextChannel = {
    adapterId:source.adapterId, account:async () => source.accountId,
    collect:async (_, cursor) => ({ cursor:(cursor ?? '') + 'x', more:false,
      events:[cursor ? { ...message, deleted:true } : { ...message, resources:['photo'] }] }),
    messageParts:() => [{ kind:'image', resourceId:'photo' }],
    resource:vi.fn(async (_, _event, _id, current, signal) => {
      await current()
      started.resolve(signal)
      return held.promise
    })
  }
  const mux = new ContextMux({ path:':memory:', channels:[channel], authorize:vi.fn(), profile:vi.fn() })
  const input = { source, sequence:1, resourceId:'photo', purpose:'preview' } as const
  const rpc = new AbortController()
  let closed = false
  try {
    await mux.call('context.source', { source, enabled:true, retention:'full' }, user)
    await mux.call('context.collect', { source }, user)
    const pending = mux.call('context.resource', input, { ...user, signal:rpc.signal })
    const signal = await started.promise
    expect(signal?.aborted).toBe(false)
    if (reason === 'shutdown') {
      mux.close()
      closed = true
      // The connector deliberately ignores cancellation. The caller still gets the Host error.
      await expect(Promise.race([pending, nextTurn()])).rejects.toMatchObject({ code:'CONTROL_UNAVAILABLE' })
    } else {
      await mux.call('context.collect', { source }, user)
      held.resolve(Buffer.from('late'))
      await expect(pending).rejects.toMatchObject({ code:'INVALID_CONTROL_REQUEST' })
    }
    expect(signal?.aborted).toBe(reason === 'shutdown')
    expect(rpc.signal.aborted).toBe(false)
    if (reason === 'withdrawal') {
      expect((await mux.call('context.history', { source }, user)).events[0]?.deleted).toBe(true)
      await expect(mux.call('context.resource', input, user)).rejects.toMatchObject({ code:'INVALID_CONTROL_REQUEST' })
    }
    expect(channel.resource).toHaveBeenCalledOnce()
  } finally {
    held.resolve(Buffer.from('late'))
    if (!closed) mux.close()
  }
})

it('keeps previews bounded and invalidates an in-flight attachment on policy change', async () => {
  const started = Promise.withResolvers<void>(), held = Promise.withResolvers<Buffer>()
  const channel: UserContextChannel = {
    adapterId: source.adapterId, account: async () => source.accountId,
    collect: async () => ({ cursor:'end', more:false, events:[{id:'id',at:18,kind:'post',text:'a'.repeat(400),senderId:'person',resources:['id_1']}] }),
    messageParts: () => [{kind:'image',resourceId:'id_1'}],
    resource: vi.fn(async () => { started.resolve(); return held.promise })
  }
  const mux = new ContextMux({path:':memory:',channels:[channel],authorize:vi.fn(),profile:vi.fn()})
  try {
    await mux.call('context.source',{source,enabled:true,retention:'full'},user)
    const saved = await mux.call('context.collect',{source},user)
    const {events:[preview]} = await mux.call('context.history',{source,recent:true},user)
    expect(preview?.text).toHaveLength(240)
    expect(preview?.parts).toBeUndefined()
    const {events:[full]} = await mux.call('context.history',{source,recent:true,bodies:true},user)
    expect(full?.text).toHaveLength(400)
    expect(full?.parts).toEqual([{kind:'image',resourceId:'id_1'}])
    const item = {source,sequence:full!.sequence}
    expect((await mux.call('context.item',item,user)).parts).toEqual(full?.parts)
    const request = {...item,resourceId:'id_1'}
    await expect(mux.call('context.resource',request,{...user,agent:{hostId:'host',agentSessionId:'agent'}})).rejects.toThrow()
    const pending = mux.call('context.resource',request,user)
    await started.promise
    await mux.call('context.source',{source,enabled:true,retention:'metadata',expectedRevision:saved.revision},user)
    held.resolve(Buffer.from('private'))
    await expect(pending).rejects.toThrow()
    await expect(mux.call('context.resource',request,user)).rejects.toThrow()
    expect(channel.resource).toHaveBeenCalledTimes(1)
  } finally { mux.close() }
})

it('serves only declared images as previews and never gives a cached thumbnail independent authority', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const resource = vi.fn(async () => png)
  const channel: UserContextChannel = {
    adapterId: source.adapterId, account: async () => source.accountId,
    collect: async () => ({ cursor:'end', more:false, events:[{id:'id',at:18,kind:'post',text:'post',senderId:'person',resources:['picture','document']}] }),
    messageParts: () => [{kind:'text',format:'markdown',text:'**Hello**'}, {kind:'image',resourceId:'picture'}, {kind:'file',resourceId:'document'}],
    resource
  }
  const mux = new ContextMux({path:':memory:',channels:[channel],authorize:vi.fn(),profile:vi.fn()})
  try {
    await mux.call('context.source',{source,enabled:true,retention:'full'},user)
    const saved = await mux.call('context.collect',{source},user)
    const list = (rich?: true) => mux.call('context.sources',{source,...(rich && {rich})},user)
    expect((await list()).sources[0]).not.toHaveProperty('canPreviewImages')
    expect((await list(true)).sources[0]).toMatchObject({canPreviewImages:true,canReadRichHistory:true})
    const {events:[message]} = await mux.call('context.history',{source,recent:true,bodies:true,rich:true},user)
    expect(message?.parts?.[0]).toHaveProperty('format','markdown')
    const ref = {source,sequence:message!.sequence}
    expect((await mux.call('context.item',ref,user)).parts?.[0]).toEqual({kind:'text',text:'**Hello**'})
    const request = {...ref,resourceId:'picture',purpose:'preview' as const}
    await expect(mux.call('context.resource',{...request,resourceId:'document'},user)).rejects.toThrow()
    expect(resource).not.toHaveBeenCalled()
    const animated = Buffer.from('GIF89a\xff\xff\xff\xff','latin1')
    resource.mockResolvedValueOnce(animated)
    await expect(mux.call('context.resource',request,user)).rejects.toMatchObject({code:'CONTROL_UNAVAILABLE'})
    // A failed preview must not poison a retry.
    resource.mockClear()
    for (let n=0;n<30;n++) {
      const image = await mux.call('context.resource',request,user)
      expect(image).toMatchObject({purpose:'preview',mimeType:'image/png',base64:png.toString('base64')})
    }
    expect(resource).toHaveBeenCalledTimes(1)
    await expect(mux.call('context.resource',request,{...user,agent:{hostId:'host',agentSessionId:'agent'}})).rejects.toThrow()
    await mux.call('context.resource',{...ref,resourceId:'picture'},user)
    expect(resource).toHaveBeenCalledTimes(2)
    const disabled = await mux.call('context.source',{source,enabled:false,retention:'full',expectedRevision:saved.revision},user)
    await expect(mux.call('context.resource',request,user)).rejects.toThrow()
    await mux.call('context.source',{source,enabled:true,retention:'full',expectedRevision:disabled.revision},user)
    await mux.call('context.resource',request,user)
    expect(resource).toHaveBeenCalledTimes(3)
  } finally { mux.close() }
})

it('bounds the preview cache independently of history size and retires derived pixels with the matching version', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(`CREATE TABLE personal_sources(source TEXT PRIMARY KEY,generation INTEGER);
      CREATE TABLE personal_signals(source TEXT,seq INTEGER,data TEXT);
      CREATE TABLE signals(source TEXT,seq INTEGER,data TEXT);`)
    const key = sourceKey(source)
    db.prepare('INSERT INTO personal_sources VALUES (?,1)').run(key)
    const cache = new PersonalImagePreviews(db)
    const request = (sequence:number) => ({source,sequence,resourceId:'picture'})
    const data = Buffer.from('bounded')
    expect(cache.read(request(1),1)).toBeUndefined()
    for (let seq=1;seq<=100;seq++) {
      db.prepare('INSERT INTO personal_signals VALUES (?,?,?)').run(key,seq,'first')
      cache.save(request(seq),1,data)
    }
    expect(db.prepare('SELECT count(*) AS n FROM personal_image_previews').get()?.n).toBe(96)
    expect(cache.read(request(4),1)).toBeUndefined()
    expect(cache.read(request(5),1)).toEqual(data)
    expect(cache.read(request(5),2)).toBeUndefined()
    const onEvict = vi.fn(() => 0)
    db.function('on_evict', onEvict)
    db.exec(`CREATE TRIGGER eviction_fault BEFORE DELETE ON personal_image_previews BEGIN
      SELECT on_evict(); SELECT RAISE(ABORT,'cleanup failed'); END`)
    db.prepare('INSERT INTO personal_signals VALUES (?,101,?)').run(key,'next')
    cache.save(request(101),1,data)
    expect(onEvict).toHaveBeenCalledOnce()
    expect(cache.read(request(101),1)).toBeUndefined()
    expect(cache.read(request(5),1)).toEqual(data)
    db.exec('DROP TRIGGER eviction_fault')
    db.exec("DELETE FROM personal_signals WHERE seq=5; UPDATE personal_signals SET data='revised' WHERE seq=6")
    cache.save(request(5),1,data)
    expect(cache.read(request(5),1)).toBeUndefined()
    expect(cache.read(request(6),1)).toBeUndefined()
    expect(cache.read(request(7),1)).toEqual(data)
    cache.save(request(101),1,data)
    expect(cache.read(request(101),1)).toEqual(data)
    db.exec('UPDATE personal_sources SET generation=generation+1')
    cache.save(request(7),1,data)
    expect(db.prepare('SELECT count(*) AS n FROM personal_image_previews').get()?.n).toBe(0)
  } finally { db.close() }
})

const tinyPhoto = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
function scheduledImages(resource: NonNullable<UserContextChannel['resource']>) {
  const channel: UserContextChannel = {
    adapterId: source.adapterId, capabilities: ['history', 'scheduled-history', 'on-demand'],
    account: async () => source.accountId,
    collect: async () => ({ cursor: 'end', more: false, events: [
      { id: 'id', at: 18, kind: 'post', senderId: 'person', text: 'post', resources: ['photo', 'movie', 'file'] }
    ] }),
    messageParts: () => [
      { kind: 'image', resourceId: 'photo' }, { kind: 'image', resourceId: 'photo' },
      { kind: 'video', resourceId: 'movie' }, { kind: 'file', resourceId: 'file' }
    ], resource
  }
  return new ContextMux({ path: ':memory:', channels: [channel], authorize: vi.fn(), profile: vi.fn() })
}

it('prepares the saved image preview without opening the timeline and leaves original downloads explicit', async () => {
  vi.useFakeTimers()
  const resource = vi.fn(async () => tinyPhoto)
  const owner = scheduledImages(resource)
  try {
    const policy = { source, enabled: true, retention: 'full', continuous: true } as const
    await owner.call('context.source', policy, user)
    await vi.advanceTimersByTimeAsync(1200)
    expect(resource).toHaveBeenCalledTimes(1)
    expect(resource).toHaveBeenCalledWith(source, expect.objectContaining({ id: 'id' }), 'photo', expect.any(Function), expect.any(AbortSignal))
    const request = { source, sequence: 1, resourceId: 'photo', purpose: 'preview' } as const
    resource.mockRejectedValue(new Error('offline'))
    expect(await owner.call('context.resource', request, user)).toMatchObject({ base64: tinyPhoto.toString('base64') })
    await vi.advanceTimersByTimeAsync(61_000)
    expect(resource).toHaveBeenCalledTimes(1)
    await expect(owner.call('context.resource', { source, sequence: 1, resourceId: 'photo' }, user)).rejects.toThrow('offline')
    await owner.call('context.source', { ...policy, retention: 'metadata' }, user)
    await expect(owner.call('context.resource', request, user)).rejects.toThrow()
    expect(resource).toHaveBeenCalledTimes(2)
  } finally { owner.close(); vi.useRealTimers() }
})

it('keeps automatic pages available when preview work is pending and discards late results on opt-out', async () => {
  vi.useFakeTimers()
  const held = Promise.withResolvers<Buffer>()
  const resource = vi.fn(async () => held.promise)
  const owner = scheduledImages(resource)
  try {
    const policy = { source, enabled: true, retention: 'full', continuous: true } as const
    await owner.call('context.source', policy, user)
    await vi.advanceTimersByTimeAsync(1200)
    expect(resource).toHaveBeenCalledOnce()
    const row = (await owner.call('context.sources', { source, includeCheckStatus: true }, user)).sources[0]!
    expect(row.checkStatus).toMatchObject({ received: 1, written: 1 })
    await owner.call('context.source', { ...policy, continuous: false }, user)
    held.resolve(tinyPhoto)
    await vi.advanceTimersByTimeAsync(1)
    resource.mockRejectedValue(new Error('offline'))
    await expect(owner.call('context.resource', { source, sequence: 1, resourceId: 'photo', purpose: 'preview' }, user))
      .rejects.toThrow('offline')
    expect(resource).toHaveBeenCalledTimes(2)
  } finally { owner.close(); vi.useRealTimers() }
})

it('never prefetches resources for details-only checks', async () => {
  vi.useFakeTimers()
  const resource = vi.fn(async () => tinyPhoto)
  const owner = scheduledImages(resource)
  try {
    await owner.call('context.source', { source, enabled: true, continuous: true, retention: 'metadata' }, user)
    await vi.advanceTimersByTimeAsync(1200)
    const result = await owner.call('context.sources', { source, includeCheckStatus: true }, user)
    expect(result.sources[0]?.checkStatus).toMatchObject({ received: 1, written: 1 })
    expect(resource).not.toHaveBeenCalled()
  } finally { owner.close(); vi.useRealTimers() }
})

it('limits queued preview references across pages, de-duplicates active work and keeps one download in flight', async () => {
  const db = new DatabaseSync(':memory:')
  const stop = new AbortController()
  const hold = Promise.withResolvers<void>()
  try {
    db.exec(`CREATE TABLE personal_signals(source TEXT,seq INTEGER,native TEXT,data TEXT);
      CREATE TABLE signals(source TEXT,seq INTEGER,native TEXT,data TEXT);`)
    const cache = new PersonalImagePreviews(db)
    const all = Array.from({ length: 104 }, (_, i) => ({
      id: String(i), at: 10, kind: 'post' as const, text: '', senderId: 'author', resources: ['file']
    }))
    const insert = db.prepare('INSERT INTO personal_signals VALUES (?,?,?,?)')
    for (const event of all) insert.run(sourceKey(source), Number(event.id) + 1, event.id, JSON.stringify(event))
    const downloads: number[] = []
    let active = 0, peak = 0
    const warm = async ({sequence}: {sequence: number}) => {
      downloads.push(sequence)
      peak = Math.max(peak, ++active)
      try { await hold.promise } finally { active-- }
    }
    cache.enqueue(source, all.slice(0, 50), 1, stop.signal, warm)
    cache.enqueue(source, all.slice(50, 100), 1, stop.signal, warm)
    cache.enqueue(source, [all[0]!, ...all.slice(98)], 1, stop.signal, warm)
    expect(downloads).toEqual([1])
    hold.resolve()
    await nextTurn()
    expect(peak).toBe(1)
    expect(downloads).toEqual([1, ...Array.from({length: 96}, (_, i) => 9 + i)])
  } finally {
    stop.abort()
    hold.resolve()
    db.close()
  }
})

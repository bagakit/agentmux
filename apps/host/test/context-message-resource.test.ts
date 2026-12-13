import { it, expect, vi } from 'vitest'
import { type UserContextChannel } from '@agentmux/core'
import { ContextMux } from '../src/context/amux/index.js'

const source = { adapterId:'test', accountId:'owner', channelId:'channel' }
const user = { assertCurrent: async () => {} }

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

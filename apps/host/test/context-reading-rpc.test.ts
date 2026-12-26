import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { connectAgentMuxRpc, AgentMuxControlServer, type UserContextParamsMap, type UserContextPort } from '@agentmux/core'
import { parseAgentMuxCliInvocation } from '../../../packages/core/src/agentmux-cli-commands.js'
import { agentMuxModuleSkill } from '../../../packages/core/src/agentmux-cli-module-skills.js'
import { getAmuxProtocolTemplate } from '../../../packages/core/src/amux-protocol.js'
import { AgentMuxRpcDispatcher } from '../../../packages/core/src/public-rpc-wire.js'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { fixture, other, person, ref, source, target } from './helpers/context-heartbeat.js'

it('routes personal matches and private Main excerpts through distinct original Unix callers', async () => {
  const registry = await rpcOwnerFixture(['private'])
  const sample = fixture()
  const owner = sample.host.owner
  const requests = vi.spyOn(owner, 'call')
  const server = new AgentMuxControlServer({
    socketPath:join(registry.root,'read.sock'), coreClients:registry.coreClients, userContext:owner
  })
  const input = join(registry.root,'input.json')
  async function parse<Method extends 'context.search' | 'context.resolve' | 'context.events' | 'context.history'>(method: Method, params: UserContextParamsMap[Method]) {
    await writeFile(input, JSON.stringify(params))
    const invocation = await parseAgentMuxCliInvocation([...method.split('.'),'--input',input])
    expect(invocation.command.method).toBe(method)
    expect(invocation.params).toEqual(params)
    return invocation.params as UserContextParamsMap[Method]
  }
  try {
    await owner.call('context.source',{source,enabled:true,retention:'full'},person)
    await sample.grant()
    sample.collect.mockResolvedValueOnce({cursor:'next',more:false,events:[
      {id:'plan',at:1,kind:'text',senderId:'writer',text:'春季海报'},
      {id:'ok',at:2,kind:'text',senderId:'editor',text:'通过',parentId:'plan'}
    ]})
    await sample.sync()
    await server.start()
    const endpoint = { transport:'unix' as const, path:server.path }
    const user = await connectAgentMuxRpc({endpoint})
    const main = await connectAgentMuxRpc({endpoint,credentials:registry.credentials})
    try {
      const search = await parse('context.search',{sources:'all',text:'海报'})
      const resolve = await parse('context.resolve',{...ref,sequence:2})
      const events = await parse('context.events',{...ref,withContext:true})
      requests.mockClear()
      const denied = {code:'CONTROL_PERMISSION_DENIED'}
      await expect(main.call('context.search',search)).rejects.toMatchObject(denied)
      await expect(user.call('context.resolve',resolve)).rejects.toMatchObject(denied)
      await expect(user.call('context.events',events)).rejects.toMatchObject(denied)
      expect(requests).not.toHaveBeenCalled()
      const hits = await user.call('context.search',search)
      expect(hits.items.map(item => item.ref)).toEqual([{source,sequence:1}])
      expect((await user.call('context.history',{source,order:'sent',recent:true,anchor:hits.items[0]!.ref.sequence})).events)
        .toContainEqual(expect.objectContaining({sequence:1,text:'春季海报'}))
      const center = await parse('context.history',{source,order:'sent',recent:true,anchor:1,limit:1,
        expectedVersion:hits.items[0]!.version,newer:true,bodies:true,checkpoint:true})
      await expect(main.call('context.history',center)).rejects.toMatchObject(denied)
      const located = await user.call('context.history',center)
      expect(located.newer).toEqual({sequence:1,at:1})
      expect(located.checkpoint).toBeDefined()
      const recheck = await parse('context.history',{...center,checkpoint:located.checkpoint!})
      await expect(main.call('context.history',recheck)).rejects.toMatchObject(denied)
      await expect(user.call('context.history',recheck)).resolves.toMatchObject({changed:null,events:located.events})
      const newer = await parse('context.history',{...center,newer:located.newer!})
      const later = await user.call('context.history',newer)
      expect(later).toMatchObject({newer:null,next:null,events:[{sequence:2,text:'通过'}]})
      const page = await main.call('context.events',events)
      const excerpt = await main.call('context.resolve',resolve)
      expect(page.contexts?.[1]).toEqual(excerpt)
      expect(excerpt.items).toMatchObject([{relation:'anchor',sequence:2,text:'通过'},{relation:'parent',sequence:1,text:'春季海报'}])
      expect(await main.call('context.events',ref)).not.toHaveProperty('contexts')
      expect(page.subscription.reviewed).toBe(0)
      expect(sample.collect).toHaveBeenCalledOnce()
      expect(sample.send).not.toHaveBeenCalled()
      sample.changeMain('successor')
      await expect(main.call('context.resolve',resolve)).rejects.toMatchObject(denied)
      expect((await user.call('context.search',search)).items).toEqual(hits.items)
    } finally {
      user.dispose()
      main.dispose()
    }
  } finally {
    await server.stop()
    await registry.close()
  }
})

it('offers the actual context commands to the heartbeat reader', () => {
  const manual = agentMuxModuleSkill('context')
  for (const command of ['search','resolve','events']) expect(manual).toContain(`amux context ${command} --input`)
  expect(getAmuxProtocolTemplate('mote-task','heartbeat-source')).toContain('withContext:true')
})

it('opens a saved conversation without search storage and retries only the search setup', async () => {
  const sample = fixture()
  await sample.host.owner.call('context.source',{source,enabled:true,retention:'full'},person)
  sample.batch('original')
  await sample.host.owner.call('context.collect',{source},person)
  sample.reopen()
  const original = DatabaseSync.prototype.exec
  const fault = vi.spyOn(DatabaseSync.prototype,'exec').mockImplementation(function (this: DatabaseSync, sql) {
    if (sql.includes('personal_search_updates')) throw new Error('Search storage unavailable')
    return original.call(this,sql)
  })
  const search = () => sample.host.owner.call('context.search',{sources:'all',text:'private'},person)
  const item = () => sample.host.owner.call('context.item',{source,sequence:1},person)
  try {
    expect((await item()).event.text).toBe('private body')
    await expect(search()).rejects.toThrow()
    expect((await item()).event.text).toBe('private body')
  } finally { fault.mockRestore() }
  expect((await search()).items.map(hit => hit.ref.sequence)).toEqual([1])
  expect(sample.collect).toHaveBeenCalledOnce()
})

it('refuses a stale batch member without discarding its independent peer', async () => {
  const registry = await rpcOwnerFixture(['private'])
  const sample = fixture()
  try {
    await sample.grant()
    sample.batch('original')
    await sample.sync()
    let release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    const service = new AgentMuxRpcService({coreClients:registry.coreClients,userContext:sample.host.owner})
    const original = service.call.bind(service)
    vi.spyOn(service,'call').mockImplementation(async (method, params, context) => {
      if (method === 'context.events') {
        await ready
        sample.changeMain('other')
        sample.changeMain('private')
      }
      const response = await original(method,params,context)
      if (method === 'context.resolve') release()
      return response
    })
    const caller = registry.credentials
    const response = await new AgentMuxRpcDispatcher(service).receive([
      {jsonrpc:'2.0',id:1,method:'context.resolve',params:{...ref,sequence:1,caller}},
      {jsonrpc:'2.0',id:2,method:'context.events',params:{...ref,caller}}
    ],{transport:'unix',signal:new AbortController().signal,stream:false,afterResponse:[],
      send:vi.fn(),activate:vi.fn(),cancel:async()=>false})
    expect(response).toMatchObject([
      {id:1,error:expect.any(Object)},
      {id:2,result:{events:[{text:'private body'}]}}
    ])
    expect(response).not.toContainEqual(expect.objectContaining({id:1,result:expect.anything()}))
  } finally { await registry.close() }
})

it('admits two protected batch members under one Main and checks both grant revisions together', async () => {
  const registry = await rpcOwnerFixture(['private'])
  const sample = fixture()
  const second = {subscriptionId:'second'}
  try {
    await sample.grant()
    await sample.grant(second.subscriptionId,'independent')
    sample.batch('original')
    await sample.sync()
    await sample.host.owner.call('context.sync',second,person)
    const service = new AgentMuxRpcService({coreClients:registry.coreClients,userContext:sample.host.owner})
    const caller = registry.credentials
    const batch = () => new AgentMuxRpcDispatcher(service).receive([
      {jsonrpc:'2.0',id:1,method:'context.resolve',params:{...ref,sequence:1,caller}},
      {jsonrpc:'2.0',id:2,method:'context.events',params:{...second,withContext:true,caller}}
    ],{transport:'unix',signal:new AbortController().signal,stream:false,afterResponse:[],
      send:vi.fn(),activate:vi.fn(),cancel:async()=>false})
    sample.assertOwnAgent.mockClear()
    sample.assertOwnAgent.mockImplementation(async () => {
      if (sample.assertOwnAgent.mock.calls.length === 3) {
        await sample.host.owner.call('context.delivery',{...ref,target,receiving:false,expectedRevision:0},person)
        await sample.host.owner.call('context.delivery',{...ref,target,receiving:true,expectedRevision:1},person)
      }
    })
    expect(await batch()).toMatchObject([{id:1,error:expect.any(Object)},{id:2,result:{contexts:[{...second,sequence:2}]}}])
    expect(sample.assertOwnAgent).toHaveBeenCalledTimes(3)
    expect(await batch()).toMatchObject([{id:1,result:{...ref,sequence:1}},{id:2,result:{contexts:[{...second,sequence:2}]}}])
  } finally { await registry.close() }
})

it('retains an independent Home when another role loses delivery during the final batch check', async () => {
  const registry = await rpcOwnerFixture(['private'])
  const sample = fixture()
  const second = {subscriptionId:'second'}
  try {
    await sample.grant()
    await sample.grant(second.subscriptionId,source.channelId,other)
    sample.batch('original')
    await sample.sync()
    const service = new AgentMuxRpcService({coreClients:registry.coreClients,userContext:sample.host.owner})
    const caller = registry.credentials
    const batch = () => new AgentMuxRpcDispatcher(service).receive([ref,second].map((input,index) =>
      ({jsonrpc:'2.0',id:index,method:'context.resolve',params:{...input,sequence:1,caller}})),
      {transport:'unix',signal:new AbortController().signal,stream:false,afterResponse:[],
        send:vi.fn(),activate:vi.fn(),cancel:async()=>false})
    expect(await batch()).toMatchObject([{id:0,result:ref},{id:1,result:second}])
    sample.assertOwnAgent.mockClear()
    sample.assertOwnAgent.mockImplementation(async () => {
      if (sample.assertOwnAgent.mock.calls.length === 4)
        await sample.host.owner.call('context.delivery',{...ref,target,receiving:false,expectedRevision:0},person)
    })
    expect(await batch()).toMatchObject([{id:0,error:expect.any(Object)},{id:1,result:second}])
  } finally { await registry.close() }
})

it.each([0,1])('rechecks the original Runtime only for fenced batch member %i', async fenced => {
  const registry = await rpcOwnerFixture(['private'])
  const sample = fixture()
  try {
    await sample.grant()
    sample.batch('original')
    await sample.sync()
    let finished = 0
    const service = new AgentMuxRpcService({coreClients:registry.coreClients,userContext:sample.host.owner,
      hostedRuntime: () => ({ assertFence() { if (finished === 2) throw Error('Original Runtime changed') } }) as never })
    const original = service.call.bind(service)
    vi.spyOn(service,'call').mockImplementation(async (method, params, context) => {
      const response = await original(method,params,context)
      finished++
      return response
    })
    const caller = registry.credentials
    const runtimeFence = {runtimeId:'original',ownerInstanceId:'first'}
    const requests = [0,1].map(id => ({jsonrpc:'2.0',id,method:'context.resolve',
      params:{...ref,sequence:1,caller,...(id === fenced && {runtimeFence})}}))
    const response = await new AgentMuxRpcDispatcher(service).receive(requests,
      {transport:'unix',signal:new AbortController().signal,stream:false,afterResponse:[],
        send:vi.fn(),activate:vi.fn(),cancel:async()=>false})
    expect(finished).toBe(2)
    expect(response).toMatchObject(requests.map(({id}) => id === fenced ? {id,error:expect.any(Object)} : {id,result:ref}))
  } finally { await registry.close() }
})

it('checks the original role, private audience and delivery revision after the Host finishes a read', async () => {
  const registry = await rpcOwnerFixture(['private'])
  const sample = fixture()
  const owner = sample.host.owner
  let beforeReply: (() => void | Promise<void>) | undefined
  const userContext: UserContextPort = {
    async call(method, input, caller) {
      const result = await owner.call(method,input,caller)
      const change = beforeReply
      beforeReply = undefined
      await change?.()
      return result
    }
  }
  const server = new AgentMuxControlServer({socketPath:join(registry.root,'reply.sock'),coreClients:registry.coreClients,userContext})
  try {
    await sample.grant()
    sample.batch('original')
    await sample.sync()
    await server.start()
    const main = await connectAgentMuxRpc({endpoint:{transport:'unix',path:server.path},credentials:registry.credentials})
    try {
      const point = () => main.call('context.resolve',{...ref,sequence:1})
      const page = () => main.call('context.events',{...ref,withContext:true})
      beforeReply = async () => {
        await owner.call('context.delivery',{...ref,target,receiving:false,expectedRevision:0},person)
        await owner.call('context.delivery',{...ref,target,receiving:true,expectedRevision:1},person)
      }
      await expect(page()).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
      expect((await page()).subscription).toMatchObject({reviewed:0,deliveryRevision:2})
      beforeReply = () => { sample.changeMain('other'); sample.changeMain('private') }
      await expect(point()).rejects.toMatchObject({code:'MOTE_MAIN_CHANGED'})
      beforeReply = () => { sample.assertOwnAgent.mockRejectedValueOnce(new Error('Audience changed')) }
      await expect(point()).rejects.toThrow()
      expect((await point()).items[0]?.text).toBe('private body')
      expect(sample.collect).toHaveBeenCalledOnce()
      const summary = {subscriptionId:'summary'}
      await owner.call('context.subscribe',{...summary,source,target:other,userId:'local',scope:{read:'summary'}},person)
      const readSummary = () => main.call('context.events',{...summary,withContext:true})
      expect((await readSummary()).events[0]?.text).toBe('private body')
      const update = async (deleted: boolean) => {
        sample.collect.mockResolvedValueOnce({cursor:deleted?'withdrawn':'restricted',more:false,events:[
          {id:'original',kind:'text',senderId:'sender',at:1,text:deleted?'':'private body',
            ...(deleted ? {deleted:true} : {mentions:[]})}
        ]})
        await sample.sync()
      }
      beforeReply = () => update(false)
      await expect(readSummary()).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
      expect((await readSummary()).contexts?.[0]?.items[0]?.state).toBe('withheld')
      beforeReply = () => update(true)
      await expect(point()).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
      expect((await page()).contexts?.[0]?.items[0]?.state).toBe('withdrawn')
    } finally { main.dispose() }
  } finally {
    await server.stop()
    await registry.close()
  }
})

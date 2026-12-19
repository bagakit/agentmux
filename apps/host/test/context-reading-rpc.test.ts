import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { connectAgentMuxRpc, AgentMuxControlServer, type UserContextParamsMap, type UserContextPort } from '@agentmux/core'
import { parseAgentMuxCliInvocation } from '../../../packages/core/src/agentmux-cli-commands.js'
import { agentMuxModuleSkill } from '../../../packages/core/src/agentmux-cli-module-skills.js'
import { getAmuxProtocolTemplate } from '../../../packages/core/src/amux-protocol.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { fixture, person, ref, source, target } from './helpers/context-heartbeat.js'

it('routes personal matches and private Main excerpts through distinct original Unix callers', async () => {
  const registry = await rpcOwnerFixture(['private'])
  const sample = fixture()
  const owner = sample.host.owner
  const requests = vi.spyOn(owner, 'call')
  const server = new AgentMuxControlServer({
    socketPath:join(registry.root,'read.sock'), coreClients:registry.coreClients, userContext:owner
  })
  const input = join(registry.root,'input.json')
  async function parse<Method extends 'context.search' | 'context.resolve' | 'context.events'>(method: Method, params: UserContextParamsMap[Method]) {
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
    } finally { main.dispose() }
  } finally {
    await server.stop()
    await registry.close()
  }
})

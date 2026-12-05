import { AgentMuxSpatialStateStore } from '@agentmux/core'
import { expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { createConnectionServices } from '@agentmux/connectors'
import { AgentMuxNotesStorage } from '@agentmux/core/notebook-store'
import { createMoteInputFixture } from '../../../packages/core/test/helpers/mote-input-owner.js'
import { createHostMoteChat } from '../src/mote-chat.js'
import { createHostContent } from '../src/content-owner.js'
import { createHostMoteMainReader } from '../src/mote-dialogue.js'
import { createHostContext } from '../src/context/index.js'

it('checks current Main and real connector membership without a bot binding or launching an Agent',async () => {
  const f = await createMoteInputFixture()
  const configurationPath = join(f.root,'configuration.json'), spatial = new AgentMuxSpatialStateStore(f.spatial.path)
  const target = { spaceId:f.graph.spaces[0]!.spaceId,zoneId:f.graph.bindings[0]!.zoneId,
    expectedResource:{hostId:'local',workspaceId:'__scratch__',workspacePath:join(f.root,'scratch')} }
  const content = createHostContent({ configurationPath,spatial,storage:new AgentMuxNotesStorage(join(f.root,'notes-location.json'),join(f.root,'notes')) })
  const main = createHostMoteMainReader({configurationPath,spatial,files:content.files!})
  const noRuntime = vi.fn(() => { throw new Error('Unexpected input or bot launch') })
  const connections = await createConnectionServices({
    directory:join(f.root,'connections'),adapters:[],
    bindings:{spatial,checkpoint:async () => noRuntime()},
    moteChat:createHostMoteChat({configurationPath,spatial,runtime:noRuntime})
  })
  const context = createHostContext({path:join(f.root,'context.sqlite'),configurationPath,main,
    agentAudience:async()=>connections, channels:[{adapterId:'example',account:async()=> 'one',collect:async()=>({events:[],more:false,cursor:'done'}),send:async()=>noRuntime()}]})
  try {
    const ref = { subscriptionId:'first' },person = {assertCurrent:async()=>{}}
    const as = (agentSessionId:string) => ({...person,agent:{agentSessionId,hostId:'local'}})
    const source = { adapterId:'example',accountId:'one',channelId:'chat' }
    await context.owner.call('context.subscribe',{ ...ref,source,target,userId:'local' },person)
    const check = vi.spyOn(connections,'assertOwnAgent')
    await expect(context.owner.call('context.ls',{target},as('member'))).rejects.toThrow()
    const page = await context.owner.call('context.ls',{target},as('primary'))
    expect(page.subscriptions).toMatchObject([{...ref,source}])
    expect(check).toHaveBeenCalledWith(target,expect.objectContaining({actor:{kind:'agent',id:'primary'}}))
    expect(noRuntime).not.toHaveBeenCalled()
  } finally { context.close(); await connections.close(); await f.close() }
},30000)

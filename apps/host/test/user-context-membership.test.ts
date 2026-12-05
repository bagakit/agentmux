import { AgentMuxSpatialStateStore, type UserContextChannel } from '@agentmux/core'
import { expect, it, onTestFinished, vi } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createConnectionServices } from '@agentmux/connectors'
import { AgentMuxNotesStorage } from '@agentmux/core/notebook-store'
import { createMoteInputFixture } from '../../../packages/core/test/helpers/mote-input-owner.js'
import { createHostMoteChat } from '../src/mote-chat.js'
import { serializeMoteQuickMode } from '../src/mote-model.js'
import { createHostContent } from '../src/content-owner.js'
import { createHostMoteMainReader } from '../src/mote-dialogue.js'
import { createHostContext } from '../src/context/index.js'
import type { HookDestination } from '../src/automation-hook-runner.js'

const ref = { subscriptionId:'first' }, person = {assertCurrent:async()=>{}}
const as = (agentSessionId:string) => ({...person,agent:{agentSessionId,hostId:'local'}})
const source = { adapterId:'example',accountId:'one',channelId:'chat' }
const rule = {event:'group',thread:'shared',prompt:'Review',revision:0,debounceMs:0,maxWaitMs:40000} as const

async function memberFixture() {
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
  const collect = vi.fn<UserContextChannel['collect']>(async()=>({events:[],more:false,cursor:'done'}))
  const context = createHostContext({path:join(f.root,'context.sqlite'),configurationPath,main,
    agentAudience:async()=>connections, channels:[{adapterId:'example',capabilities:['automation'],account:async()=> 'one',collect,send:async()=>noRuntime()}]})
  onTestFinished(async()=>{ context.close(); await connections.close(); await f.close() })
  await context.owner.call('context.subscribe',{ ...ref,source,target,userId:'local' },person)
  const change = (sessionId:string,conversationRevision:string) => writeFile(f.motePath,serializeMoteQuickMode('',{
    conversation:{hostId:'local',sessionId,displayWorkspaceId:'__scratch__',groupId:'group',tabId:'tab-'+sessionId,regionId:'region-'+sessionId},
    conversationRevision
  }))
  return {context,main,target,noRuntime,check:vi.spyOn(connections,'assertOwnAgent'),collect,change}
}

async function pendingDelivery({context,target,collect}:Awaited<ReturnType<typeof memberFixture>>, session:string) {
  const accepted = vi.fn()
  const dispatch = vi.fn<HookDestination['threads']['dispatch']>(async(_,body,tick,current,_report,_path,_authorize,_original,_agent,verify)=>{
    await current()
    await verify!(session)
    accepted(body)
    return {conversationId:'thread',agentSessionId:session,messageId:tick.operationId}
  })
  context.runner.start({threads:{dispatch,isDispatching:()=>false,inspectOccurrence:vi.fn(),reconcileOccurrence:vi.fn(),readHistory:vi.fn()},
    resource:async()=>({path:target.expectedResource.workspacePath})})
  const now = vi.spyOn(Date,'now').mockReturnValue(Date.now()+10)
  onTestFinished(()=>{ now.mockRestore() })
  collect.mockResolvedValueOnce({cursor:'first',more:false,events:[{id:'message',kind:'text',at:Date.now(),senderId:'other',
    text:'private message',automationEvent:'group'}]})
  await context.runner.poll()
  const status = async () => (await context.automationHooks.call('automation.history',
    {target,from:0,to:Number.MAX_SAFE_INTEGER},person)).events[0]?.execution?.status
  expect(await status()).toBe('pending')
  return {accepted,status}
}

it('checks current Main and real connector membership without a bot binding or launching an Agent',async () => {
  const {context,target,noRuntime,check} = await memberFixture()
  await expect(context.owner.call('context.ls',{target},as('member'))).rejects.toThrow()
  const page = await context.owner.call('context.ls',{target},as('primary'))
  expect(page.subscriptions).toMatchObject([{...ref,source}])
  expect(check).toHaveBeenCalledWith(target,expect.objectContaining({actor:{kind:'agent',id:'primary'}}))
  expect(noRuntime).not.toHaveBeenCalled()
},30000)

it('keeps delegation for the successor but discards a queued edit across two Main changes',async()=>{
  const f = await memberFixture()
  const {context:{automationHooks:hooks},main,target,change,noRuntime} = f
  const input = {...ref,target,enabled:true}
  await hooks.call('automation.hook',{...input,delegated:true},person)
  const primary = as('primary'), successor = as('member')
  await hooks.call('automation.hook',{...input,rule},primary)
  const delivery = await pendingDelivery(f,'member')
  await change('member','second')
  await expect(hooks.call('automation.hooks',{target},primary)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  const page = await hooks.call('automation.hooks',{target},successor)
  expect(page).toEqual({hooks:[{...ref,source,enabled:false,executable:true,delegated:true,rules:[{...rule,enabled:true,revision:1}]}],next:null})
  const update = {...input,rule:{...rule,revision:1,prompt:'New prompt'}}
  // A role change already in the Home queue finishes after admission, before the edit.
  const serial = main.withRole
  vi.spyOn(main,'withRole').mockImplementationOnce(async(home,commit)=>{
    await serial(home,async()=>{
      await change('primary','third')
      await change('member','fourth')
    })
    return serial(home,commit)
  })
  await expect(hooks.call('automation.hook',update,successor)).rejects.toMatchObject({code:'MOTE_MAIN_CHANGED'})
  expect(await hooks.call('automation.hooks',{target},successor)).toEqual(page)
  await f.context.runner.poll()
  expect(await delivery.status()).toBe('accepted')
  expect(delivery.accepted).toHaveBeenCalledTimes(1)
  expect((await hooks.call('automation.hook',update,successor)).rules).toEqual([{...update.rule,revision:2,enabled:true}])
  expect(noRuntime).not.toHaveBeenCalled()
},30000)

it.each([['member','shared'],['stranger','shared'],['member','mote'],['stranger','mote']] as const)(
  'checks the exact Hook destination %s with real connector membership (%s)',async (session,policy)=>{
  const f = await memberFixture()
  const {context,target,noRuntime,check} = f
  const {thread:_,...base}=rule
  const selected = policy==='shared' ? rule : {...base,destination:{kind:policy}}
  if (policy==='mote') context.runner.start({threads:{validateDestination:async()=>{},dispatch:vi.fn(),isDispatching:()=>false,
    inspectOccurrence:vi.fn(),reconcileOccurrence:vi.fn(),readHistory:vi.fn()},resource:async()=>({path:target.expectedResource.workspacePath})})
  await context.automationHooks.call('automation.hook',{...ref,target,rule:selected,enabled:true},person)
  const {accepted,status} = await pendingDelivery(f,session)
  await context.runner.poll()
  expect(check).toHaveBeenCalledWith(target,expect.objectContaining({agentHostId:'local',actor:{kind:'agent',id:session}}))
  expect(accepted).toHaveBeenCalledTimes(session==='member'?1:0)
  expect(await status()).toBe(session==='member'?'accepted':'cancelled')
  expect(noRuntime).not.toHaveBeenCalled()
},30000)

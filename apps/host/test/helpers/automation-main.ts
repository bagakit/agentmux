import { writeFile } from 'node:fs/promises'
import { serializeMoteQuickMode } from '../../src/mote-model.js'
import { join } from 'node:path'
import { expect, onTestFinished, vi } from 'vitest'
import { AgentMuxSpatialStateStore, type ContextSignal, type UserContextChannel } from '@agentmux/core'
import { MoteDialogueStore } from '@agentmux/core/mote-dialogue-store'
import { AgentMuxNotesStorage } from '@agentmux/core/notebook-store'
import { createConnectionServices } from '@agentmux/connectors'
import { AutomationRuntime } from '@agentmux/automation/runtime'
import { AgentMuxControlServer } from '../../../../packages/core/src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../../../../packages/core/src/public-rpc-client.js'
import { createMoteInputFixture } from '../../../../packages/core/test/helpers/mote-input-owner.js'
import { runCompiledObjectCli } from '../../../../packages/core/test/helpers/object-cli-rpc.js'
import { createHostContent } from '../../src/content-owner.js'
import { createHostContext } from '../../src/context/index.js'
import { createHostMoteChat } from '../../src/mote-chat.js'
import { createHostMoteMainReader, createHostMoteDialogue } from '../../src/mote-dialogue.js'
import { createMoteScheduleThreads } from '../../src/mote-schedule-threads.js'

/** Real MOTE role, private membership, RPC, durable input and Context stores.
 * Only channel arrivals and the native Agent endpoint are synthetic. */
export async function automationMainFixture() {
  const f = await createMoteInputFixture()
  onTestFinished(f.close)
  const configurationPath = join(f.root,'configuration.json')
  const spatial = new AgentMuxSpatialStateStore(f.spatial.path)
  const target = { spaceId:f.graph.spaces[0]!.spaceId, zoneId:f.graph.bindings[0]!.zoneId,
    expectedResource:{hostId:'local',workspaceId:'__scratch__',workspacePath:join(f.root,'scratch')} }
  const content = createHostContent({configurationPath,spatial,
    storage:new AgentMuxNotesStorage(join(f.root,'notes-location.json'),join(f.root,'notes'))})
  const main = createHostMoteMainReader({configurationPath,spatial,files:content.files!})
  const original = await main.readCurrentMoteMain(target)
  expect(original.current?.sessionId).toBe('primary')
  const path = original.resource!.zonePath!
  const prior = (await f.store.readMetadata('primary'))!
  await f.store.compareAndSwapMetadata(prior,{...prior,workspacePath:path})
  await f.inner.registry.load('local')
  f.inner.kernel.status = vi.fn(async (id:string)=>({...f.run(id),pid:1234,workspacePath:id===prior.run.runId ? path : f.root}))
  const unexpected = vi.fn(():never=>{throw Error('Unexpected bot, agent launch or member dispatch')})
  const connections = await createConnectionServices({ directory:join(f.root,'connections'),adapters:[],
    bindings:{spatial,checkpoint:unexpected},
    moteChat:createHostMoteChat({configurationPath,spatial,runtime:unexpected}) })
  onTestFinished(()=>connections.close())
  const source = {adapterId:'example',accountId:'personal',channelId:'release-v2'}
  const subscriptionId = 'work-room'
  const pending: ContextSignal[] = []
  const collect = vi.fn<UserContextChannel['collect']>(async (room,cursor,check,_signal,options)=>{
    await check()
    return {events:room.channelId===source.channelId && options?.automation ? pending.splice(0) : [],
      cursor:String(Number(cursor)+1),more:false}
  })
  const send = vi.fn<NonNullable<UserContextChannel['send']>>(async (_room,_request,check)=>{
    await check()
    return {messageId:'unexpected-send'}
  })
  // arrive() explicitly polls each frozen wall-clock step. Real time spent
  // starting a CLI process must not start a competing poll between those steps.
  const context = createHostContext({path:join(f.root,'events.sqlite'),configurationPath,main,automation:new AutomationRuntime(()=>0),
    agentAudience:async()=>connections,channels:[{adapterId:source.adapterId,capabilities:['automation','history','send'],
      account:async()=>source.accountId,collect,send}]})
  onTestFinished(()=>context.close())
  const resource = async()=>({path,moteId:original.identity!.moteId,executors:()=>[]})
  const threads = createMoteScheduleThreads({path:join(f.root,'threads.sqlite'),resource,
    client:()=>f.client,owners:{main,agents:{resolve:unexpected}},launch:unexpected})
  const moteDialogue = createHostMoteDialogue({main,spatial,store:new MoteDialogueStore(join(f.root,'main.sqlite')),
    clientForHost:host=>host==='local' ? f.client : unexpected()})
  const server = new AgentMuxControlServer({socketPath:join(f.root,'work.sock'),coreClients:f.coreClients,
    files:content.files!,spatialState:f.spatial,moteDialogue,
    userContext:context.owner,automationHooks:context.automationHooks})
  await server.start()
  onTestFinished(()=>server.stop())
  const endpoint = {transport:'unix' as const,path:server.path}
  const user = await connectAgentMuxRpc({endpoint})
  onTestFinished(()=>user.dispose())
  const agent = await connectAgentMuxRpc({endpoint,credentials:{agentSessionId:'primary',capability:f.capability}})
  onTestFinished(()=>agent.dispose())
  const switchMain = async(sessionId:'member'|'primary')=>{
    await writeFile(f.motePath,serializeMoteQuickMode('',{conversation:{
      ...original.current!,sessionId,tabId:'tab-'+sessionId,regionId:'region-'+sessionId
    }}))
    expect((await main.readCurrentMoteMain(target)).current?.sessionId).toBe(sessionId)
  }
  const successor = await connectAgentMuxRpc({endpoint,credentials:{agentSessionId:'member',capability:f.capability}})
  onTestFinished(()=>successor.dispose())
  const submit = async (prompt:string,operationId:string)=>{
    await user.call('space.mote.dialogue.input.submit',{target,expectedRoleRevision:original.roleRevision!,input:{
      agentSessionId:'primary',operationId,prompt,expectedRun:{runId:prior.run.runId},execution:'immediate',
      admissionIntent:{kind:'native-conversation',source:{providerId:'codex',nativeSessionId:'primary-native'}}
    }})
    return vi.waitFor(()=>{
      const entry=f.writes.find(item=>item.key?.kind==='prompt' && item.key.submissionId===operationId)
      if (!entry) throw Error('Original private Main submission not yet visible')
      return entry
    },{timeout:10000})
  }
  const ref = {target,subscriptionId}
  const grant = {...ref,source,userId:'local' as const}
  await user.call('context.subscribe',{...grant,subscriptionId:'older-room',source:{...source,channelId:'release-v1'}})
  await user.call('context.subscribe',grant)
  const delegate = () => user.call('automation.hook',{...ref,enabled:false,delegated:true,delegatedObservation:'main'})
  const cli = (args:string[],stdin='') => runCompiledObjectCli(['--endpoint','unix:'+server.path,...args],{
    HOME:f.root,TMPDIR:f.root,PATH:process.env.PATH,AGENTMUX_RUNTIME_DIRECTORY:f.root,
    AGENTMUX_STATE_DIRECTORY:join(f.root,'state'),AGENTMUX_MESSAGE_QUEUE_PATH:join(f.root,'messages.ndjson'),
    AGENTMUX_AGENT_SESSION_STORE:join(f.root,'sessions.json'),AGENTMUX_AGENT_SESSION_ID:'primary',
    AGENTMUX_AGENT_CAPABILITY:f.capability
  },stdin,30000)
  // Advance the channel check and the chosen debounce without changing an occurrence or its receipt.
  const time = Date.now.bind(Date)
  let offset = 0
  const now = vi.spyOn(Date,'now').mockImplementation(()=>time()+offset)
  onTestFinished(()=>{now.mockRestore()})
  let sequence=0
  const arrive = async (text:string,debounceMs:number) => {
    f.idle()
    offset+=16000
    pending.push({id:'arrival-'+(++sequence),at:Date.now(),senderId:'release-owner',kind:'text',text,
      mentions:[source.accountId],automationEvent:'mention'})
    await context.runner.poll()
    offset+=debounceMs+1
    await context.runner.poll()
  }
  const delivered = async()=>{
    const latest=(await user.call('context.sharing',{source})).items[0]?.latest
    if (!latest) throw Error('No event receipt on the original subscription')
    const {scheduleId,at,submissionId}=latest
    await vi.waitFor(async()=>expect(await threads.reportingInput(scheduleId,at,submissionId))
      .toMatchObject({agentSessionId:'primary',runId:prior.run.runId}),{timeout:10000})
    const entry=f.writes.find(item=>item.key?.kind==='prompt' && item.key.submissionId===submissionId)
    if (!entry) throw Error('Original native input not observed')
    return {latest,entry}
  }
  context.runner.start({threads,resource})
  return {path,submit,switchMain,successor,target,ref,source,delegate,user,agent,cli,arrive,delivered,collect,send,unexpected,writes:f.writes}
}

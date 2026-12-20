// @vitest-environment happy-dom
import { bridge as preload, owningBridge } from './helpers/first-execution-ipc-bridge'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { fixturePath as _hygiene_fixturePath } from '../scripts/lib/fixture-values.mjs'
import { fixtureEpoch as _reshape_fixtureEpoch } from '../../../test/fixture-values.mjs'
import { DEFAULT_CONFIG } from '../src/main/config-store'
import type { AgentSessionControl, AppConfig } from '../src/shared/contracts'
import { AgentMuxMemoryAgentSessionStore, AgentProviderRegistry, loadSessionHistorySources,
  type AgentMuxClient, type AgentSessionHistoryPage, type AgentSessionHistoryObservationHandle } from '@agentmux/core'
import { localRuntimeConnector } from './helpers/local-runtime-connector.js'
import { RuntimeController } from '../src/main/runtime-controller'
import { SESSION_HISTORY_OBSERVATION_CHANNEL, type RuntimeEndpointWarning } from '../src/shared/contracts'
import { createRendererHistoryObservation } from '../src/renderer/src/lib/history-observation'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  try { for (const dispose of cleanup.splice(0).reverse()) await dispose() }
  finally { vi.unstubAllEnvs(); vi.restoreAllMocks(); preload.invoke.mockClear() }
})

const host = { id: 'local', kind: 'local', label: 'Local' } as const
const control:AgentSessionControl={kind:'agent',hostId:host.id,agentSessionId:'synthetic-session',run:{runId:'healthy-run'}}
const page:AgentSessionHistoryPage={agentSessionId:control.agentSessionId,source:{providerId:'codex',nativeSessionId:'native-main'},items:[{id:'persisted-item',kind:'user-message',contentParts:[{kind:'text',text:'original  \n'},{kind:'resource',resourceType:'image',reference:_hygiene_fixturePath("synthetic/screenshot.png")}]}],nextCursor:'opaque'}
function directClient() {
  return {
    connect: vi.fn().mockResolvedValue(undefined), connectRuntime: vi.fn().mockResolvedValue(undefined),
    onEvent: vi.fn().mockReturnValue(vi.fn()), dispose: vi.fn().mockResolvedValue(undefined),
    writeAgent: vi.fn().mockResolvedValue(undefined)
  }
}
function replaceLocal(controller: RuntimeController, client = directClient()) {
  controller.commit({ hosts: [{ id: host.id, config: host, client: client as unknown as AgentMuxClient,
    executionHost: { kind: host.kind, dispose: vi.fn() } as never }], removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  return client
}
async function fixture(){
 const store=new AgentMuxMemoryAgentSessionStore()
 await store.compareAndSwap(null,{kind:'agent',agentSessionId:control.agentSessionId,providerId:'codex',executorId:'specific-codex',hostId:control.hostId,
 workspacePath:_hygiene_fixturePath("synthetic"),run:control.run,retiredRuns:[],hookBindingId:'private-binding',hookToken:'private-token',createdAt:_reshape_fixtureEpoch(0, 0, 1),updatedAt:_reshape_fixtureEpoch(0, 0, 1),
 nativeHandle:{kind:'provider',providerId:'codex',sessionId:'native-main'}})
 const providers = new AgentProviderRegistry()
 const client = {
   ...directClient(), providers,
   forwardRpc: vi.fn(async () => ({ catalog: providers.catalog() })),
   sessionHistorySources: vi.fn(async (options?: Parameters<typeof loadSessionHistorySources>[1]) => loadSessionHistorySources(store, options)),
   observeSessionHistory: vi.fn(), sessionHistoryPage: vi.fn().mockResolvedValue(page)
 }
 const config:AppConfig={...structuredClone(DEFAULT_CONFIG),executors:{
 'specific-codex':{providerId:'codex',label:'Specific Codex',command:_hygiene_fixturePath("synthetic/specific-codex"),args:['--config','model="specific"'],env:{CODEX_HOME:_hygiene_fixturePath("synthetic/specific-home")},injectAgentMuxGuide:false},
 'other-codex':{providerId:'codex',label:'Other Codex',command:_hygiene_fixturePath("synthetic/other-codex"),args:[],env:{CODEX_HOME:_hygiene_fixturePath("synthetic/other-home")},injectAgentMuxGuide:false}
 }}
 return {client,config,store}
}
async function owner() {
  const current = await fixture()
  const controller = new RuntimeController(current.store, localRuntimeConnector)
  cleanup.push(() => controller.dispose())
  replaceLocal(controller, current.client)
  return { ...current, controller }
}
async function ipcOwner() {
  const { client, config, store } = await fixture()
  const root = await mkdtemp(_hygiene_fixturePath('tmp/amux-history-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const channel = await owningBridge({ client: Object.assign(client, {
    agentMessageQueuePath: () => join(root, 'messages.ndjson')
  }) as unknown as AgentMuxClient, config, store })
  cleanup.push(channel.dispose)
  const event = { sender: channel.sender, senderFrame: channel.sender.mainFrame }
  return { controller: channel.runtime, client, event }
}
it('actual preload/registered IPC/RuntimeController use trusted exact durable Executor invocation without connecting a Run',async()=>{
 const {client} = await ipcOwner()
 client.connect.mockRejectedValue(new Error('synthetic Runtime is temporarily unavailable'))
 await expect(preload.api!.sessions.historyPage(control,{cursor:'native-opaque',limit:30})).resolves.toBe(page)
 expect(preload.invoke).toHaveBeenCalledExactlyOnceWith('sessions:historyPage',control,{cursor:'native-opaque',limit:30})
 expect(client.sessionHistorySources).toHaveBeenCalledExactlyOnceWith({agentSessionId:control.agentSessionId})
 expect(client.connectRuntime).not.toHaveBeenCalled()
  expect(client.connect).not.toHaveBeenCalled()
  expect(client.sessionHistoryPage).toHaveBeenCalledExactlyOnceWith('synthetic-session',{
   cursor:'native-opaque',limit:30,commandOverride:_hygiene_fixturePath("synthetic/specific-codex"),args:['--config','model="specific"'],env:{CODEX_HOME:_hygiene_fixturePath("synthetic/specific-home")}
  })
})
it('actual snapshot IPC preserves separate observation steps and the unverified Runtime cut', async () => {
 const {controller}=await ipcOwner()
 const reading:RuntimeEndpointWarning={hostId:host.id,step:'Reading retained History sources',scope:'observation',availability:'connected',
  code:'CONTROL_UNAVAILABLE',message:'Original Store read failed',recovery:'Retry original metadata read'}
 const catalog:RuntimeEndpointWarning={...reading,step:'Reading Provider catalog',availability:'unverified',message:'Original catalog read failed'}
 const runtime:RuntimeEndpointWarning={hostId:reading.hostId,step:'Connecting to Runtime',availability:'connected',code:'CONTROL_UNAVAILABLE',
  message:'Connection completed after this cut',recovery:'Read the current Runtime cut'}
 vi.spyOn(controller,'snapshot').mockResolvedValue({sessions:[],recoveryCandidates:[],runtimeEndpointWarnings:[
  reading,catalog,{...runtime,availability:'unverified',message:'Runtime was omitted from the read cut'}]})
 vi.spyOn(controller,'endpointWarningSnapshot').mockReturnValue([reading,catalog,runtime])
  const snapshot=await preload.api!.sessions.snapshot()
  expect(snapshot.runtimeEndpointWarnings).toEqual([reading,catalog,{...runtime,availability:'unverified',message:'Runtime was omitted from the read cut'}])
})

it('actual preload and IPC distinguish partial History observations from strict complete catalogue reads', async () => {
 const {controller,client,event}=await ipcOwner()
 const failure=new Error('Other Host retained Store read failed')
 const other={ ...directClient(),sessionHistorySources:vi.fn().mockRejectedValue(failure),forwardRpc:vi.fn().mockRejectedValue(failure) }
 controller.commit({hosts:[{id:'other',config:{id:'other',kind:'ssh',label:'Other',hostname:'other.invalid'},client:other as unknown as AgentMuxClient,
  executionHost:{kind:'ssh',dispose:vi.fn()} as never}],removedHostIds:[],reservedHostIds:[],hostSignatures:new Map()})
 // The SSH metadata owner has already connected. Supply that header after commit
 // so the test can distinguish observation from a new background connection.
 Object.assign(other,{runtimeOwnerIdentity:()=>({availability:'connected'})})
  const observed=await preload.api!.sessions.historySources({observation:true})
  expect(observed.sources.map(source=>[source.hostId,source.agentSessionId])).toEqual([[control.hostId,control.agentSessionId]])
  expect(observed.warnings).toEqual([expect.objectContaining({hostId:'other',scope:'observation',message:failure.message})])
  expect(preload.invoke).toHaveBeenLastCalledWith('sessions:historySources',{observation:true})
  await expect(preload.api!.sessions.historySources()).rejects.toBe(failure)
  expect(preload.invoke).toHaveBeenLastCalledWith('sessions:historySources')
  await expect(preload.api!.sessions.historySources({observation:true,hostId:control.hostId})).resolves.toEqual({sources:observed.sources,warnings:[]})
  expect(other.sessionHistorySources).toHaveBeenCalledTimes(2)
  await expect(preload.api!.sessions.historySources({observation:true,hostId:'guessed'})).rejects.toMatchObject({code:'UNKNOWN_HOST'})
  await expect(preload.handlers.get('sessions:historySources')!(event,{observation:true,untrusted:true})).rejects.toThrow('exact observation mode')
  expect(client.connect).not.toHaveBeenCalled();expect(other.connect).not.toHaveBeenCalled()
  await controller.write(control,'still healthy exact input','user')
  expect(client.writeAgent).toHaveBeenCalledExactlyOnceWith({agentSessionId:control.agentSessionId,expectedRun:control.run,data:'still healthy exact input',source:'user'})
  const providerRead=await preload.api!.providers.list({observation:true})
  expect(client.forwardRpc).toHaveBeenCalledExactlyOnceWith('agent.provider.ls',{hostId:'local'}, {}, undefined)
  expect(other.forwardRpc).toHaveBeenCalledExactlyOnceWith('agent.provider.ls',{hostId:'local'}, {}, undefined)
  expect(providerRead.catalog).toEqual(client.providers.catalog())
  expect(providerRead.catalog.length).toBeGreaterThan(0)
  expect(providerRead.warnings).toEqual([expect.objectContaining({hostId:'other',scope:'observation',step:'Reading Provider catalog',message:failure.message})])
  expect(preload.invoke).toHaveBeenLastCalledWith('providers:list',{observation:true})
  await expect(preload.api!.providers.list()).resolves.toEqual(providerRead.catalog)
  expect(preload.invoke).toHaveBeenLastCalledWith('providers:list')
  await expect(preload.handlers.get('providers:list')!(event,{observation:false})).rejects.toThrow('exact observation mode')
})

it('picks only Renderer page fields and never accepts a command/environment override from IPC input',async()=>{
 const {controller,client,config}=await owner()
 await controller.sessionHistoryPage(control,{cursor:'opaque',limit:5,commandOverride:_hygiene_fixturePath("untrusted/command"),args:['untrusted'],env:{CODEX_HOME:_hygiene_fixturePath("untrusted/home")}} as never,config)
 expect(client.sessionHistoryPage).toHaveBeenCalledExactlyOnceWith(control.agentSessionId,{
  cursor:'opaque',limit:5,commandOverride:_hygiene_fixturePath("synthetic/specific-codex"),args:['--config','model="specific"'],env:{CODEX_HOME:_hygiene_fixturePath("synthetic/specific-home")}
 })
})
it('rejects another Session response and refuses Terminal control without native calls',async()=>{
 const {controller,client,config}=await owner()
 client.sessionHistoryPage.mockResolvedValueOnce({...page,agentSessionId:'foreign-session'})
 await expect(controller.sessionHistoryPage(control,undefined,config)).rejects.toThrow('another Session')
 client.sessionHistoryPage.mockClear()
 await expect(controller.sessionHistoryPage({kind:'terminal',hostId:host.id,runId:'healthy-run',run:{runId:'healthy-run'}} as unknown as AgentSessionControl,undefined,config)).rejects.toThrow('requires an Agent Session')
 expect(client.connect).not.toHaveBeenCalled();expect(client.sessionHistoryPage).not.toHaveBeenCalled()
})
it.each([
  ['missing-executor', 'Missing Agent Executor configuration: specific-codex'],
  ['wrong-provider', 'specific-codex is bound to Provider claude'],
  ['wrong-host', 'Runtime host is not configured: other-host']
] as const)('fails %s reading before reading the native page without changing the independent input path',async (reason, expected)=>{
 const {controller,client,config}=await owner()
 if(reason==='missing-executor') delete config.executors['specific-codex']
 if(reason==='wrong-provider') config.executors['specific-codex']!.providerId='claude'
 await expect(controller.sessionHistoryPage(reason==='wrong-host'?{...control,hostId:'other-host'}:control,undefined,config)).rejects.toThrow(expected)
 expect(client.sessionHistoryPage).not.toHaveBeenCalled()
 expect(client.connect).not.toHaveBeenCalled()
 expect(client.connectRuntime).not.toHaveBeenCalled()
 await controller.write(control,'healthy synthetic input','user')
 expect(client.writeAgent).toHaveBeenCalledExactlyOnceWith({agentSessionId:control.agentSessionId,expectedRun:control.run,data:'healthy synthetic input',source:'user'})
})
it('a bounded history failure never gates the independently working Core input path',async()=>{
 const {controller,client,config}=await owner()
 client.sessionHistoryPage.mockRejectedValueOnce(new Error('native response exceeds byte budget'))
 await expect(controller.sessionHistoryPage(control,undefined,config)).rejects.toThrow('byte budget')
 await controller.write(control,'healthy synthetic input','user')
 expect(client.writeAgent).toHaveBeenCalledExactlyOnceWith({agentSessionId:control.agentSessionId,expectedRun:control.run,data:'healthy synthetic input',source:'user'})
})
it('keeps host reconfiguration reservations and rejects a response from a retired host identity',async()=>{
 const {controller,client,config}=await owner()
 const reservations=(controller as unknown as {hostReconfigurationReservations:Set<string>}).hostReconfigurationReservations
 reservations.add(control.hostId)
 await expect(controller.sessionHistoryPage(control,undefined,config)).rejects.toThrow('being reconfigured')
 expect(client.sessionHistoryPage).not.toHaveBeenCalled()
 reservations.delete(control.hostId)
 let resolve!:(value:AgentSessionHistoryPage)=>void
 client.sessionHistoryPage.mockImplementationOnce(()=>new Promise(done=>{resolve=done}))
 const read=controller.sessionHistoryPage(control,undefined,config)
 await vi.waitFor(()=>expect(client.sessionHistoryPage).toHaveBeenCalledOnce())
 controller.commit({hosts:[],removedHostIds:[control.hostId],reservedHostIds:[],hostSignatures:new Map()})
 resolve(page)
 await expect(read).rejects.toThrow('host configuration changed')
 expect(client.connect).not.toHaveBeenCalled()
})

it('actual trusted IPC/preload observation owns its token, filters other notices and releases pending/late resources',async()=>{
 const {client}=await ipcOwner()
 const observe = createRendererHistoryObservation(preload.api!.sessions.observeHistory)
 let deliver!:(event:unknown)=>void
 let ready!:(handle:AgentSessionHistoryObservationHandle)=>void
 client.observeSessionHistory.mockImplementation(async(_id,listener)=>{deliver=listener;return await new Promise(resolve=>{ready=resolve})})
 const calls = preload.invoke.mock.calls
  const receive=vi.fn(),abort=new AbortController()
  const pending=observe(control,receive,{signal:abort.signal})
  await vi.waitFor(()=>expect(client.observeSessionHistory).toHaveBeenCalledTimes(1))
  expect(client.observeSessionHistory.mock.calls[0]).toEqual([control.agentSessionId,expect.any(Function),{
   commandOverride:_hygiene_fixturePath("synthetic/specific-codex"),args:['--config','model="specific"'],env:{CODEX_HOME:_hygiene_fixturePath("synthetic/specific-home")},signal:expect.any(AbortSignal)
  }])
  const token=calls[0]![1]
  expect(token).toEqual(expect.any(String))
  const receivers = preload.listeners.get(SESSION_HISTORY_OBSERVATION_CHANNEL)!
  expect(receivers.size).toBe(1)
  const receiveWire = [...receivers][0]!
  expect(receiveWire).toBeTypeOf('function')
  const notice={kind:'invalidated',agentSessionId:control.agentSessionId,source:page.source}
  receiveWire({}, {token:'another-token',observation:notice})
  receiveWire({}, {token,observation:{...notice,agentSessionId:'foreign-session'}})
  expect(receive).toHaveBeenCalledTimes(0)
  deliver(notice);expect(receive).toHaveBeenCalledExactlyOnceWith(notice)
  const observeHandler=preload.handlers.get('sessions:observeHistory')!
  await expect(Promise.resolve().then(() => observeHandler({sender:{id:999}},'foreign',control))).rejects.toThrow('Untrusted application')
  expect(client.observeSessionHistory).toHaveBeenCalledTimes(1)
  const rejected=pending.catch(error=>error)
  const disposeHandle=vi.fn()
  abort.abort(new Error('Visible consumer left'))
  await vi.waitFor(()=>expect(calls).toEqual([['sessions:observeHistory',token,control],['sessions:releaseHistoryObservation',token]]))
  expect(receivers.size).toBe(0)
  ready({source:page.source,dispose:disposeHandle})
  expect(await rejected).toBe(abort.signal.reason)
  expect(disposeHandle).toHaveBeenCalledTimes(1)
  deliver(notice);expect(receive).toHaveBeenCalledTimes(1)
  expect(client.connect).toHaveBeenCalledTimes(0)
  expect(client.connectRuntime).not.toHaveBeenCalled()
  expect(client.writeAgent).toHaveBeenCalledTimes(0)
})

it('retiring the exact observed Host reports unavailable and releases its watch while healthy replacement input remains available',async()=>{
 const {controller,client,config}=await owner()
 const dispose=vi.fn()
 client.observeSessionHistory.mockResolvedValue({source:page.source,dispose})
 const receive=vi.fn()
 const handle=await controller.observeSessionHistory(control,receive,config,new AbortController().signal)
 const replacement = replaceLocal(controller)
 expect(client.connect).not.toHaveBeenCalled()
 expect(client.connectRuntime).not.toHaveBeenCalled()
 expect(replacement.connect).not.toHaveBeenCalled()
 expect(replacement.connectRuntime).not.toHaveBeenCalled()
 expect(receive).toHaveBeenCalledExactlyOnceWith({kind:'unavailable',agentSessionId:control.agentSessionId,code:'AGENT_SESSION_HISTORY_SOURCE_CHANGED',message:'History host configuration changed. The current window is kept; refresh its source.'})
 expect(dispose).toHaveBeenCalledTimes(1)
 handle.dispose();expect(dispose).toHaveBeenCalledTimes(1)
 await controller.write(control,'healthy replacement input','user')
 expect(replacement.writeAgent).toHaveBeenCalledExactlyOnceWith({agentSessionId:control.agentSessionId,expectedRun:control.run,data:'healthy replacement input',source:'user'})
 expect(replacement.connectRuntime).toHaveBeenCalledTimes(1)
 expect(replacement.connect).not.toHaveBeenCalled()
 expect(client.writeAgent).not.toHaveBeenCalled()
})

it('retiring a Host during observer acquisition aborts it and disposes a late handle without another notice',async()=>{
 const {controller,client,config}=await owner()
 let ready!:(handle:AgentSessionHistoryObservationHandle)=>void
 let deliver!:(event:unknown)=>void
 let signal!:AbortSignal
 client.observeSessionHistory.mockImplementation(async(_id,listener,options)=>{
  deliver=listener;signal=options.signal
  return await new Promise(resolve=>{ready=resolve})
 })
 const receive=vi.fn()
 const pending=controller.observeSessionHistory(control,receive,config,new AbortController().signal)
 const rejected=pending.catch(error=>error)
 await vi.waitFor(()=>expect(client.observeSessionHistory).toHaveBeenCalledTimes(1))
 const replacement = replaceLocal(controller)
 expect(client.connect).not.toHaveBeenCalled()
 expect(client.connectRuntime).not.toHaveBeenCalled()
 expect(replacement.connect).not.toHaveBeenCalled()
 expect(replacement.connectRuntime).not.toHaveBeenCalled()
 expect(signal.aborted).toBe(true)
 expect(receive.mock.calls.map(([event])=>[event.kind,event.code])).toEqual([['unavailable','AGENT_SESSION_HISTORY_SOURCE_CHANGED']])
 const dispose=vi.fn();ready({source:page.source,dispose})
 expect(await rejected).toBeInstanceOf(Error)
 expect(dispose).toHaveBeenCalledTimes(1)
 deliver({kind:'invalidated',agentSessionId:control.agentSessionId,source:page.source})
 expect(receive).toHaveBeenCalledTimes(1)
 expect(client.connect).toHaveBeenCalledTimes(0)
 expect(client.writeAgent).toHaveBeenCalledTimes(0)
})

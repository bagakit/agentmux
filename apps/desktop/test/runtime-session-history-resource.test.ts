// @vitest-environment happy-dom
import { bridge as preload, owningBridge } from './helpers/first-execution-ipc-bridge'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { fixturePath as _hygiene_fixturePath } from '../scripts/lib/fixture-values.mjs'
import { fixtureEpoch as _reshape_fixtureEpoch } from '../../../test/fixture-values.mjs'
import { DEFAULT_CONFIG } from '../src/main/config-store'
import type { AgentSessionControl, AppConfig } from '../src/shared/contracts'
import { createHash } from 'node:crypto'
import { AgentMuxMemoryAgentSessionStore, loadSessionHistorySources, type AgentMuxClient } from '@agentmux/core'
import { readSessionHistoryTextResource } from '@agentmux/core/session-history-content'
import { localRuntimeConnector } from './helpers/local-runtime-connector.js'
import { RuntimeController } from '../src/main/runtime-controller'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  try { for (const dispose of cleanup.splice(0).reverse()) await dispose() }
  finally { vi.unstubAllEnvs(); vi.restoreAllMocks(); preload.invoke.mockClear() }
})
const control:AgentSessionControl={kind:'agent',hostId:'local',agentSessionId:'synthetic-session',run:{runId:'healthy-run'}}
const source = { providerId: 'codex' as const, nativeSessionId: 'native-main' }
async function fixture(){
 const store=new AgentMuxMemoryAgentSessionStore()
 await store.compareAndSwap(null,{kind:'agent',agentSessionId:control.agentSessionId,providerId:'codex',executorId:'specific-codex',hostId:control.hostId,
 workspacePath:_hygiene_fixturePath("synthetic"),run:control.run,retiredRuns:[],hookBindingId:'private-binding',hookToken:'private-token',createdAt:_reshape_fixtureEpoch(0, 0, 1),updatedAt:_reshape_fixtureEpoch(0, 0, 1),
 nativeHandle:{kind:'provider',providerId:'codex',sessionId:'native-main'}})
 const client = {
   sessionHistorySources: vi.fn(async (options?: Parameters<typeof loadSessionHistorySources>[1]) => loadSessionHistorySources(store, options)),
   sessionHistoryResource: vi.fn(), writeAgent: vi.fn().mockResolvedValue(undefined),
   connect: vi.fn().mockResolvedValue(undefined), connectRuntime: vi.fn().mockResolvedValue(undefined),
   onEvent: vi.fn().mockReturnValue(vi.fn()), dispose: vi.fn().mockResolvedValue(undefined)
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
  controller.commit({hosts:[{id:control.hostId,config:{id:'local',kind:'local',label:'Local'},
    client:current.client as unknown as AgentMuxClient,executionHost:{kind:'local',dispose:vi.fn()} as never}],
    removedHostIds:[],reservedHostIds:[],hostSignatures:new Map()})
  return { ...current, controller }
}

const resourceRequest={source,turnId:'original-turn',recordId:'persisted-item',partIndex:1,expectedReference:_hygiene_fixturePath("synthetic/screenshot.png")}
const resourceResponse={agentSessionId:control.agentSessionId,source,turnId:'original-turn',recordId:'persisted-item',partIndex:1,reference:_hygiene_fixturePath("synthetic/screenshot.png"),result:{status:'unavailable',code:'MISSING',message:'The original file is absent.'}}
it('resource IPC/preload keeps the recorded target and trusted Executor on its original Host without connecting Runtime',async()=>{
  const { client, config, store } = await fixture()
  client.sessionHistoryResource.mockResolvedValue(resourceResponse)
  const root = await mkdtemp(_hygiene_fixturePath('tmp/amux-resource-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const channel = await owningBridge({ client: Object.assign(client, {
    agentMessageQueuePath: () => join(root, 'messages.ndjson')
  }) as unknown as AgentMuxClient, config, store })
  cleanup.push(channel.dispose)
  await expect(preload.api!.sessions.historyResource(control,resourceRequest)).resolves.toStrictEqual(resourceResponse)
  expect(preload.invoke).toHaveBeenCalledExactlyOnceWith('sessions:historyResource',control,resourceRequest)
  expect(client.sessionHistorySources).toHaveBeenCalledExactlyOnceWith({ agentSessionId: control.agentSessionId })
  expect(client.sessionHistoryResource).toHaveBeenCalledExactlyOnceWith(control.agentSessionId,{...resourceRequest,commandOverride:_hygiene_fixturePath("synthetic/specific-codex"),args:['--config','model="specific"'],env:{CODEX_HOME:_hygiene_fixturePath("synthetic/specific-home")}})
  expect(client.connect).not.toHaveBeenCalled();expect(client.connectRuntime).not.toHaveBeenCalled();expect(client.writeAgent).not.toHaveBeenCalled()
})
it('resource reads strip Renderer invocation and reject another exact response target without disturbing healthy input',async()=>{
 const {controller,client,config}=await owner();client.sessionHistoryResource.mockResolvedValue(resourceResponse)
 await controller.sessionHistoryResource(control,{...resourceRequest,commandOverride:_hygiene_fixturePath("untrusted/command"),env:{KEY:'untrusted'}} as never,config)
 expect(client.sessionHistoryResource.mock.calls[0]![1]).toMatchObject({commandOverride:_hygiene_fixturePath("synthetic/specific-codex"),env:{CODEX_HOME:_hygiene_fixturePath("synthetic/specific-home")}})
 client.sessionHistoryResource.mockResolvedValue({...resourceResponse,recordId:'other'})
 const rejectedTarget=await controller.sessionHistoryResource(control,resourceRequest,config).then(()=>null,(error:Error)=>error)
 expect(rejectedTarget).toBeInstanceOf(Error);expect(rejectedTarget?.message).toContain('another recorded target')
 await controller.write(control,'healthy input','user');expect(client.writeAgent).toHaveBeenCalledExactlyOnceWith({agentSessionId:control.agentSessionId,expectedRun:control.run,data:'healthy input',source:'user'})
})
it('complete recorded text follows every original resource offset through the Session owner',async()=>{
 const {controller,client,config}=await owner()
 const original={kind:'text' as const,text:'original start '+ 'recorded body '.repeat(22000)+' original end'}
 const bytes=Buffer.from(JSON.stringify(original)),sha256=createHash('sha256').update(bytes).digest('hex')
 const request={...resourceRequest,partIndex:0}
 const part={kind:'resource' as const,resourceType:'text' as const,reference:request.expectedReference,
  content:{encoding:'json-utf8' as const,kind:'text' as const,byteLength:bytes.length,sha256}}
 client.sessionHistoryResource.mockImplementation(async(_id,input)=>{
  const offsetBytes=input.offsetBytes??0,fragment=bytes.subarray(offsetBytes,offsetBytes+input.maxBytes)
  return {...resourceResponse,partIndex:0,result:{status:'fragment' as const,encoding:'json-utf8' as const,
   dataBase64:fragment.toString('base64'),byteLength:fragment.length,offsetBytes,totalBytes:bytes.length,sha256,
   nextOffsetBytes:offsetBytes+fragment.length===bytes.length?null:offsetBytes+fragment.length}}
 })
 await expect(readSessionHistoryTextResource(part,0,request,input=>controller.sessionHistoryResource(control,input,config))).resolves.toEqual(original)
 const offsets=client.sessionHistoryResource.mock.calls.map(([,input])=>input.offsetBytes)
 expect(offsets).toEqual([0,128*1024,256*1024])
 expect(client.sessionHistoryResource.mock.calls.every(([id,input])=>id===control.agentSessionId&&input.expectedReference===request.expectedReference&&input.recordId===request.recordId)).toBe(true)
 expect(client.connect).not.toHaveBeenCalled();expect(client.connectRuntime).not.toHaveBeenCalled();expect(client.writeAgent).not.toHaveBeenCalled()
})
it('resource Host removal while reading cannot return stale bytes, and unknown Hosts do not call another device',async()=>{
 const {controller,client,config}=await owner();let resolve!:(value:typeof resourceResponse)=>void
 client.sessionHistoryResource.mockImplementation(()=>new Promise(done=>{resolve=done}))
 const read=controller.sessionHistoryResource(control,resourceRequest,config)
 await vi.waitFor(()=>expect(client.sessionHistoryResource).toHaveBeenCalledOnce())
 controller.commit({hosts:[],removedHostIds:[control.hostId],reservedHostIds:[],hostSignatures:new Map()});resolve(resourceResponse)
 const rejectedHost=await read.then(()=>null,(error:Error)=>error)
 expect(rejectedHost).toBeInstanceOf(Error);expect(rejectedHost?.message).toContain('host configuration changed')
 client.sessionHistoryResource.mockClear()
 await expect(controller.sessionHistoryResource({...control,hostId:'other-device'},resourceRequest,config)).rejects.toThrow('not configured')
 expect(client.sessionHistoryResource).not.toHaveBeenCalled();expect(client.connect).not.toHaveBeenCalled();expect(client.connectRuntime).not.toHaveBeenCalled()
})

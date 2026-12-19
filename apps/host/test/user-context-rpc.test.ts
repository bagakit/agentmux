import { afterEach, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { createMoteInputFixture } from '../../../packages/core/test/helpers/mote-input-owner.js'
import { createHostContent } from '../src/content-owner.js'
import { createHostMoteMainReader } from '../src/mote-dialogue.js'
import { createHostContext } from '../src/context/index.js'
import { ContextMux } from '../src/context/amux/index.js'
import { createHostMoteMembership } from '../src/mote-membership.js'
import { AgentMuxNotesStorage } from '@agentmux/core/notebook-store'
import { AgentMuxError, AgentMuxSpatialStateStore, type UserContextChannel, type ContinuousProgressLoop } from '@agentmux/core'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { motePresenceSourceId } from '@agentmux/core/mote-preferences'

const closes: Array<() => unknown> = []
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close() })
const ref = { subscriptionId: 'project-1' }
const source = { adapterId:'example',accountId:'alice',channelId:'room' }
const op = { ...ref, operationId:'approve-1' }

it('checks the local user account through the CLI and Host without a grant or a Mote lookup', async () => {
  const f = await createMoteInputFixture()
  closes.push(f.close)
  const path = join(f.root, 'user-context.sqlite')
  await writeFile(join(f.root, 'feishu-user-token'), 'private-test-token', { mode: 0o600 })
  vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', undefined)
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({
    code: 0, data: { open_id: 'ou_verified', name: 'Not shared' }
  }))
  vi.stubGlobal('fetch', fetch)
  closes.push(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
  const authorize = vi.fn()
  const owner = new ContextMux({ path, authorize, profile: vi.fn() })
  closes.push(() => owner.close())
  const calls = vi.spyOn(owner, 'call')
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'account.sock'), coreClients: f.coreClients, userContext: owner })
  await server.start()
  closes.push(() => server.stop())
  const asMain = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path },
    credentials: { agentSessionId: 'primary', capability: f.capability } })
  closes.push(() => asMain.dispose())
  const input = { adapterId: 'feishu' }
  await expect(asMain.call('context.accounts', input)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(asMain.call('context.account', input)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(calls).not.toHaveBeenCalled()
  await expect(owner.call('context.account', input, { agent: { hostId: 'local', agentSessionId: 'primary' },
    assertCurrent: async () => {} })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(fetch).not.toHaveBeenCalled()
  const list = await runCompiledObjectCli(['--endpoint', 'unix:' + server.path, 'context', 'accounts', '--input', '-'],
    objectCliEnvironment(f.root), JSON.stringify(input), 30000)
  expect(JSON.parse(list.stdout).result).toEqual({ ...input, accountIds: [], custom: false, hasDefault: true })
  expect(fetch).not.toHaveBeenCalled()
  const result = await runCompiledObjectCli(['--endpoint', 'unix:' + server.path, 'context', 'account', '--input', '-'],
    objectCliEnvironment(f.root), JSON.stringify(input), 30000)
  expect(result.code, result.stdout + result.stderr).toBe(0)
  expect(JSON.parse(result.stdout).result).toEqual({ ...input, accountId: 'ou_verified' })
  expect(result.stdout + result.stderr).not.toContain('private-test-token')
  expect(fetch).toHaveBeenCalledOnce()
  expect(authorize).not.toHaveBeenCalled()
  expect(existsSync(path)).toBe(false)
}, 60000)

it('real local CLI, authenticated Main, original role and schedule occurrence use the same subscription and action receipt',async () => {
  const f = await createMoteInputFixture()
  closes.push(f.close)
  const target = { spaceId:f.graph.spaces[0]!.spaceId,zoneId:f.graph.bindings[0]!.zoneId,
    expectedResource:{ hostId:'local',workspaceId:'__scratch__',workspacePath:join(f.root,'scratch') } }
  const configurationPath = join(f.root,'configuration.json'), spatial = new AgentMuxSpatialStateStore(f.spatial.path)
  const content = createHostContent({ configurationPath, spatial, storage:new AgentMuxNotesStorage(join(f.root,'notes-location.json'),join(f.root,'notes')) })
  const main = createHostMoteMainReader({configurationPath, spatial,files:content.files!})
  const original = await main.readCurrentMoteMain(target)
  const collect = vi.fn<UserContextChannel['collect']>(async (_source, _cursor, current) => {
    await current()
    return { events:[{ id:'external',kind:'text',senderId:'person',at:100,text:'new fact' }],more:false,cursor:'1' }
  })
  const send = vi.fn<NonNullable<UserContextChannel['send']>>(async (_source,_approval,current) => { await current(); return {messageId:'platform'} })
  const member = createHostMoteMembership(spatial)
  let external = false
  const audit = vi.fn(async () => {})
  const context = createHostContext({path:join(f.root,'user-context.sqlite'),configurationPath,main,channels:[{adapterId:'example',capabilities:['account','history','automation'],account:async()=>source.accountId,collect,send,openWindow:()=> 'first'}],
    agentAudience:async () => ({ assertOwnAgent:async (home,caller) => {
      await audit()
      if (external || !await member(home,{hostId:caller.agentHostId!,agentSessionId:caller.actor.id})) throw new Error('external audience')
    } }) })
  closes.push(()=>context.close())
  const server = new AgentMuxControlServer({socketPath:join(f.root,'context.sock'),coreClients:f.coreClients,
    userContext:context.owner,automationHooks:context.automationHooks})
  await server.start(); closes.push(()=>server.stop())
  const endpoint = {transport:'unix' as const,path:server.path}
  const rpc = await connectAgentMuxRpc({ endpoint })
  closes.push(()=>rpc.dispose())
  const asMain = await connectAgentMuxRpc({ endpoint,credentials:{agentSessionId:'primary',capability:f.capability} })
  closes.push(()=>asMain.dispose())
  const cli = async (action:string,input:unknown,agent=false,module='context') => {
    const env = objectCliEnvironment(f.root,agent ? { AGENTMUX_AGENT_SESSION_ID:'primary',AGENTMUX_AGENT_CAPABILITY:f.capability } : {})
    const r = await runCompiledObjectCli(['--endpoint','unix:'+server.path,module,action,'--input','-'],env,JSON.stringify(input),30000)
    expect(r.code,r.stdout+r.stderr).toBe(0)
    return JSON.parse(r.stdout).result
  }
  const grant = { ...ref,target,source,userId:'local' as const }
  await expect(asMain.call('context.subscribe',grant)).rejects.toThrow()
  await expect(asMain.call('context.sources', { source })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  const originalSource = await rpc.call('context.source', { source, enabled: true, retention: 'full' })
  expect(await cli('sources', { source })).toEqual({ sources: [originalSource], next: null })
  await expect(rpc.call('context.subscribe', { ...grant, expectedRetention: 'metadata' })).rejects.toThrow(/retention/)
  expect((await rpc.call('context.ls', { target })).subscriptions).toEqual([])
  expect((await cli('subscribe', { ...grant, expectedRetention: 'full' })).source).toEqual(source)
  const enable = { ...ref, target, enabled: true }
  await expect(asMain.call('automation.hook',enable)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  const controls = {executable:true,delegated:false,rules:[],context:{receiving:true,read:'full',retention:'full',archive:false}}
  await expect(asMain.subscribe('context.watch', {}, { onInitial() {}, onEvent() {} })).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  await expect(asMain.call('context.sharing',{})).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  const off = {...ref,target,receiving:false,expectedRevision:0}
  await expect(asMain.call('context.delivery',off)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  await rpc.call('context.delivery',off)
  await expect(asMain.call('context.events',ref)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  expect((await rpc.call('context.sharing',{})).items[0]?.hook.context?.receiving).toBe(false)
  await rpc.call('context.delivery',{...off,receiving:true,expectedRevision:1})
  expect(await rpc.call('automation.hooks',{target})).toEqual({hooks:[{...ref,source,enabled:false,...controls}],next:null})
  expect(await cli('hook',enable,false,'automation')).toEqual({...ref,source,enabled:true,...controls})
  const rule = {event:'group' as const,thread:'shared' as const,prompt:'review',revision:0,debounceMs:30000,maxWaitMs:120000}
  await expect(asMain.call('automation.hook',{...enable,rule})).rejects.toThrow()
  await expect(asMain.call('automation.hook',{...enable,delegated:true})).rejects.toThrow()
  expect((await cli('hook',{...enable,delegated:true},false,'automation')).delegated).toBe(true)
  const saved = await cli('hook',{...enable,rule},true,'automation')
  expect(saved.rules).toEqual([{...rule,enabled:true,revision:1}])
  expect((await asMain.call('automation.hooks',{target})).hooks[0]?.rules).toEqual(saved.rules)
  await expect(asMain.call('automation.hook',{...enable,rule})).rejects.toThrow()
  expect((await rpc.call('automation.hook',{...enable,delegated:false})).rules).toEqual([{...rule,enabled:false,revision:2}])
  expect(await asMain.call('automation.hooks',{target})).toEqual({hooks:[{...ref,source,enabled:true}],next:null})
  const managedSource = {sourceId:motePresenceSourceId(original.identity!),revision:original.roleRevision!}
  const loop = { loopId:'heartbeat',managedSource,status:'active',agentSessionId:'primary',hostId:'local',lastOutcome:'sent',
    lastInputRef:{managedSource,inputKey:{agentSessionId:'primary',submissionId:'tick-1'}} } as ContinuousProgressLoop
  await context.heartbeat(target,{ ...loop,lastOutcome:'unknown' })
  await context.heartbeat(target,{ ...loop,agentSessionId:'stranger' })
  expect(collect).not.toHaveBeenCalled()
  const readMain = vi.spyOn(main,'readCurrentMoteMain').mockRejectedValueOnce(Error('temporary failure'))
  const recheckMain = vi.spyOn(main,'assertCurrent')
  await expect(context.heartbeat(target,loop)).rejects.toThrow('temporary failure')
  readMain.mockResolvedValueOnce({...original,status:'unconfirmed',current:null})
  await expect(context.heartbeat(target,loop)).rejects.toMatchObject({ code:'CONTROL_UNAVAILABLE' })
  await Promise.all([context.heartbeat(target,loop), context.heartbeat(target,loop)])
  await context.heartbeat(target,loop)
  expect(readMain).toHaveBeenCalledTimes(3)
  expect(recheckMain).toHaveBeenCalledTimes(5)
  expect(collect).toHaveBeenCalledTimes(1)
  const history = { target, from:0, to:Date.now()+1 }
  await expect(asMain.call('automation.history',history)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  await expect(asMain.call('automation.history',{...history,...ref})).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  expect((await cli('history',{...history,subscriptionId:'unknown'},false,'automation')).events).toEqual([])
  expect((await cli('history',{...history,...ref},false,'automation')).events).toEqual([
    { ...ref, id:1, at:expect.any(Number), scheduleId:loop.loopId, submissionId:'tick-1', through:1 }
  ])
  const next = { ...loop,lastInputRef: { ...loop.lastInputRef!,inputKey:{ ...loop.lastInputRef!.inputKey,submissionId:'tick-2' } } }
  const denied = new AgentMuxError('Private membership changed','CONTROL_PERMISSION_DENIED')
  audit.mockResolvedValueOnce(undefined).mockRejectedValueOnce(denied)
  await expect(context.heartbeat(target,next)).rejects.toBe(denied)
  expect(collect).toHaveBeenCalledTimes(1)
  await context.heartbeat(target,next)
  expect(collect).toHaveBeenCalledTimes(2)
  const page = await cli('events',ref,true)
  expect(page.events).toMatchObject([{id:'external',text:'new fact'}])
  const read = { ...ref,sequence:page.events[0].sequence }
  expect((await asMain.call('context.read',read)).source).toEqual(source)
  expect((await asMain.call('context.review',read)).pending).toBe(false)
  external = true
  await expect(asMain.call('context.events',ref)).rejects.toThrow()
  external = false
  const approval = {...op,source,text:'reply'}
  await expect(asMain.call('context.approve',approval)).rejects.toThrow()
  await rpc.call('context.approve',approval)
  expect((await cli('send',op,true)).messageId).toBe('platform')
  expect((await asMain.call('context.send',op)).status).toBe('sent')
  expect(send).toHaveBeenCalledTimes(1)
  collect.mockResolvedValueOnce({events:[],cursor:'page-2',more:true}).mockRejectedValueOnce(Error('token expired'))
  expect((await rpc.call('context.sync',ref)).more).toBe(true)
  expect((await rpc.call('context.sync',ref)).issue).toBeTruthy()
  expect((await cli('sync',{...ref,restartWindow:true},true)).issue).toBeNull()
  expect(collect.mock.calls.at(-1)?.[1]).toBe('first')
  await rpc.call('context.revoke',ref)
  await expect(asMain.call('context.events',ref)).rejects.toThrow()
  expect((await rpc.call('context.inspect',op)).messageId).toBe('platform')
},90000)

it('reads one exact personal attachment through the compiled context resource command', async () => {
  const f = await createMoteInputFixture()
  closes.push(f.close)
  const user = { assertCurrent: async () => {} }
  const resource = vi.fn<NonNullable<UserContextChannel['resource']>>(async (original, event, key, current) => {
    await current()
    expect([original,event.id,key]).toEqual([source,'native','file_1'])
    return Buffer.from('example')
  })
  const owner = new ContextMux({
    path: join(f.root,'context.sqlite'), authorize: vi.fn(), profile: vi.fn(),
    channels: [{ adapterId:source.adapterId, account:async () => source.accountId, resource,
      collect:async () => ({ cursor:'done',more:false,events:[
        { id:'native',kind:'file',resources:['file_1'],text:'Report.pdf',senderId:'person',at:1 }
      ] }) }]
  })
  closes.push(() => owner.close())
  await owner.call('context.source',{source,enabled:true,retention:'full'},user)
  await owner.call('context.collect',{source},user)
  const server = new AgentMuxControlServer({ socketPath:join(f.root,'resource.sock'),coreClients:f.coreClients,userContext:owner })
  await server.start()
  closes.push(() => server.stop())
  async function read(method:string, input:object) {
    const result = await runCompiledObjectCli(['--endpoint','unix:' + server.path,'context',method,'--input','-'],
      objectCliEnvironment(f.root),JSON.stringify(input),30000)
    expect(result.code,result.stderr + result.stdout).toBe(0)
    return JSON.parse(result.stdout).result
  }
  const { events } = await read('history',{source,recent:true,bodies:true})
  expect(resource).not.toHaveBeenCalled()
  const request = {source,sequence:events[0].sequence,resourceId:events[0].resources[0]}
  expect(await read('resource',request)).toEqual({...request,mimeType:'application/octet-stream',base64:'ZXhhbXBsZQ=='})
  expect(resource).toHaveBeenCalledTimes(1)
}, 90000)

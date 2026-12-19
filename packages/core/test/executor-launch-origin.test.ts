import { afterEach,expect,it,vi } from 'vitest'
import { copyFile,mkdir,mkdtemp,rm,readFile,writeFile,chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join,resolve } from 'node:path'
import { spawn } from 'node:child_process'
import * as core from '../src/index.js'
import { createWorkspaceLayout,createWorkbenchViewLayout } from '../src/spatial-layout.js'
import { captureExecutorInvocation,readExecutorInvocation } from '../src/agent-executor-invocation.js'
import { AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import { readSessionObservationMetadata } from '../src/captured-history-contract.js'
import { cloneSession } from '../src/agent-session-identity.js'
import { nativeHistoryFixture,jsonl } from './fixtures/native-history-session.js'
import { parseRpcAgentSession } from "../src/agent-session-codec.js";
import { headlessFixture,until } from './helpers/headless-runtime-fixture.js'
import { ScratchTopics } from '../../../apps/host/src/mote-resources.js'
import { directoryIdentity,homeZoneId,SCRATCH_WORKSPACE_ID } from '../../../apps/host/src/mote-model.js'
const cleanup:Array<()=>Promise<unknown>>=[]
afterEach(async()=>{try{for(const close of cleanup.splice(0).reverse())await close()}finally{vi.unstubAllEnvs()}})
const loader=resolve(import.meta.dirname,'helpers/executor-origin-node-loader.mjs')
async function cli(f:Awaited<ReturnType<typeof headlessFixture>>,method:string[],input:any){
  return new Promise<any>((yes,no)=>{const child=spawn(process.execPath,['--experimental-transform-types','--import',loader,resolve(import.meta.dirname,'../src/agentmux.ts'),'--endpoint','unix:'+f.socketPath,...method,'--host',input.hostId,'--session',input.agentSessionId,'--source',input.source],{env:f.env,stdio:['pipe','pipe','pipe']});let out='',err='';child.stdout.on('data',data=>out+=data);child.stderr.on('data',data=>err+=data);child.on('error',no);child.on('close',code=>code===0?yes(JSON.parse(out).result):no(new Error(err)));child.stdin.end(JSON.stringify(input))})
}
it('private invocation validates its complete original owner and never enters public Session decoding',()=>{
  const source=captureExecutorInvocation('generic','original','create-original','a'.repeat(64),{commandOverride:'/original',args:['arg'],env:{PRIVATE_SECRET:'value'}})!
  const owner={providerId:'generic',executorId:'original',creation:{createOperationId:'create-original',intentDigest:'a'.repeat(64),executorInvocationDigest:source.digest,initialPrompt:'not-requested' as const}}
  expect(readExecutorInvocation(owner,source.value)?.options.env).toEqual({PRIVATE_SECRET:'value'})
  expect(()=>readExecutorInvocation({...owner,executorId:'another'},source.value)).toThrowError(/original creation execution source/i)
  expect(()=>readExecutorInvocation(owner,{...source.value,executor:{...source.value.executor,options:{env:{PRIVATE_SECRET:'changed'}}}})).toThrowError(/original creation execution source/i)
  const { executorInvocationDigest: _digest, ...withoutDigest } = owner.creation
  expect(readExecutorInvocation({ ...owner, creation: withoutDigest }, undefined)).toBeUndefined()
  const session={kind:'agent',agentSessionId:'original',providerId:'generic',executorId:'original',hostId:'local',workspacePath:'/private/original',run:{runId:'run'},retiredRuns:[],createdAt:1,updatedAt:1,creation:owner.creation}
  expect(JSON.stringify(cloneSession({...session,executorInvocation:source.value,hookBindingId:'original-binding',hookToken:'original-token'} as any))).not.toContain('PRIVATE_SECRET')
  expect(parseRpcAgentSession(session).creation?.executorInvocationDigest).toBe(source.digest)
  expect(()=>parseRpcAgentSession({...session,executorInvocation:source.value})).toThrow()
})
it.each(['memory', 'file'] as const)('%s Store requires the original registration only for unbound Host launches through preparation, commit and retirement', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'origin-dependency-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const store = kind === 'memory' ? new AgentMuxMemoryAgentSessionStore() : new core.AgentMuxFileAgentSessionStore(join(root, 'sessions.db'))
  for (const executorId of ['ordinary', 'profiled']) {
    const agentSessionId = 'session-' + executorId, createOperationId = 'create-' + executorId, intentDigest = 'a'.repeat(64)
    const reservation = { kind: 'create' as const, agentSessionId, operationId: core.agentLifecycleOperationIdentity('create', agentSessionId, createOperationId),
      reservationId: 'reserve-' + executorId, ownerId: 'fixture-owner', ownerPid: process.pid, expiresAt: Date.now() + 60_000 }
    const binding = executorId === 'profiled' ? captureExecutorInvocation('generic', executorId, createOperationId, intentDigest,
      { commandOverride: process.execPath, args: [], env: {} }) : undefined
    const seed = { kind: 'agent' as const, providerId: 'generic', agentSessionId, hostId: 'local', executorId, workspacePath: root,
      hookBindingId: 'b'.repeat(43), hookToken: 't'.repeat(43), capabilityHash: 'c'.repeat(43), createdAt: 1, updatedAt: 1,
      ...(binding ? { executorInvocation: binding.value } : {}),
      creation: { createOperationId, initialPrompt: 'not-requested' as const, intentDigest, executorRevision: 'e'.repeat(64),
        ...(binding ? { executorInvocationDigest: binding.digest,
          executorProfile: { id: 'selected', label: 'Selected', strategy: 'priority' as const, attempted: ['selected'] } } : {}) } }
    const referenced = () => store.hostExecutorReferenced('local', executorId)
    await store.reserveLifecycle(reservation)
    const prepared = await store.prepareCreate(reservation, seed)
    expect(await referenced()).toBe(!binding)
    const run = { runId: 'run-' + executorId }
    await store.commitLifecycle(prepared, { ...seed, run, retiredRuns: [], creation: { ...seed.creation, createdRun: run } })
    expect(await referenced()).toBe(!binding)
    const stop = { ...reservation, kind: 'stop' as const, expectedRun: run, operationId: 'stop-' + executorId, reservationId: 'stop-' + executorId,
      stopOperation: { daemonInstance: 'fixture-native', operationKey: 'stop-' + executorId, runId: run.runId } }
    await store.reserveLifecycle(stop)
    await store.commitLifecycle(stop, null)
    expect(await referenced()).toBe(!binding)
    expect((await store.readRetiredAgentSession(agentSessionId))?.executorInvocation).toEqual(binding?.value)
  }
})

it.each(['explicit SDK', 'agent.open', 'profile SDK', 'profile agent.open'] as const)('%s creation uses its original Executor source for public history and native resume across owner restart', async source => {
  const hosted = source.endsWith('agent.open'), profiled = source.startsWith('profile ')
  const ambient=await mkdtemp(join(tmpdir(),'origin-ambient-'));cleanup.push(()=>rm(ambient,{recursive:true,force:true}))
  vi.stubEnv('ORIGIN_PROFILE_ROOT',ambient);vi.stubEnv('ORIGIN_PRIVATE_SENTINEL','unrelated-host-environment')
  const f = await headlessFixture({ ownerEntry: resolve(import.meta.dirname, 'helpers/executor-origin-host.mjs'),
    ownerNodeArgs: ['--experimental-transform-types', '--import', loader] })
  cleanup.push(async()=>{try{const client=await f.client();for(const session of await client.readAgentSessions())await client.stopAgent(session.agentSessionId,session.run)}finally{await f.cleanup()}})
  const workspace={id:SCRATCH_WORKSPACE_ID,hostId:'local',name:'Private origin',path:join(f.root,'scratch'),kind:'folder'};await mkdir(workspace.path)
  const topic=await new ScratchTopics().ensureMote(workspace,'view:origin-private'),spaceId=directoryIdentity('local',topic.identityDirectoryPath!),zoneId=homeZoneId(spaceId)
  const originalCommand=join(f.root,'original-command.mjs');await copyFile(resolve(import.meta.dirname,'helpers/executor-origin-cli.mjs'),originalCommand);await chmod(originalCommand,0o700)
  const profileRoot=join(f.root,'private-executor-profile'),privateSecret='private-original-executor-secret',configurationPath=join(f.env.AGENTMUX_STATE_DIRECTORY!,'original-configuration.json')
  const launch = { providerId: 'origin-fixture', label: 'Original', command: originalCommand, args: ['original-argument'],
    env: { ORIGIN_PROFILE_ROOT: profileRoot, ORIGIN_PRIVATE_SENTINEL: privateSecret }, injectAgentMuxGuide: false }
  const rotation = { strategy: 'priority' as const, fallback: true, profiles: [
    { id: 'first', label: 'First', command: launch.command, args: launch.args, env: launch.env },
    { id: 'second', label: 'Second', command: join(f.root, 'unselected-command') }
  ] }
  const configured = profiled ? { ...launch, command: join(f.root, 'unselected-base'), args: ['wrong-base'],
    env: { ORIGIN_PROFILE_ROOT: ambient, ORIGIN_PRIVATE_SENTINEL: 'wrong-base' }, rotation } : launch
  const config = { workspaces: [workspace], executors: { original: configured }, appearance: {} }
  await writeFile(configurationPath,JSON.stringify(config))
  const spatial=new core.AgentMuxSpatialStateStore(join(f.env.AGENTMUX_STATE_DIRECTORY!,'spatial-state.json')),current=await spatial.read()
  const graph={spaces:[{spaceId,kind:'mote' as const,name:'Private',hostId:'local',directoryPath:topic.physicalDirectoryPath!,projectId:null,topicId:topic.id}],zones:[{zoneId,workspaceId:workspace.id,kind:'home' as const,hostId:'local',directoryPath:topic.physicalDirectoryPath!,branch:null}],bindings:[{spaceId,zoneId}],tabs:[{tabId:'tab',zoneId,workspaceId:workspace.id,name:'Original',regionIds:['region']}],regions:[{tabId:'tab',regionId:'region',kind:'launcher' as const,agentSessionId:null,runId:null,execution:null}],layouts:{[workspace.id]:createWorkspaceLayout('group',['tab'])},tabLayouts:{tab:createWorkbenchViewLayout('region')},resources:{}}
  await spatial.commit({expectedRevision:current?.revision??0,graph})
  let client = await f.client()
  const createOperationId = 'create-original-private-source', executorId = 'original', prompt = 'Original creation question'
  let sid: string, revision: string | undefined
  if (hosted) {
    const inventory = await client.listHostExecutors({ refresh: false, executorId })
    revision = inventory.executors.find(item => item.executorId === executorId)?.configRevision
    expect(revision).toEqual(expect.stringMatching(/^[a-f0-9]{64}$/u))
    const rpc = await core.connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.socketPath } })
    cleanup.push(() => rpc.dispose())
    const opened = await rpc.call('agent.open', { operationId: createOperationId, content: { kind: 'new-agent', executorId, prompt },
      destination: { spaceId, zoneId, tabId: 'tab', regionId: 'region' }, focus: false })
    expect(opened.agent, JSON.stringify(opened)).not.toBeNull()
    sid = opened.agent!.agentSessionId
  } else {
    const session = await client.createAgent({ createOperationId, providerId: launch.providerId, executorId, prompt,
      workspacePath: topic.physicalDirectoryPath!, commandOverride: configured.command, args: configured.args, env: configured.env,
      ...(profiled ? { executorRotation: rotation } : {}),
      injectAgentMuxGuide: launch.injectAgentMuxGuide })
    sid = session.agentSessionId
  }
  const before=await until(()=>client.statusAgent(sid),value=>value.run.state==='running','private original process')
  const initial=await client.inspectAgentCreation(sid)
  if (initial.kind !== 'agent') throw Error('Expected the active original creation')
  expect(initial.creation?.createOperationId).toBe(createOperationId)
  expect(initial.creation?.executorRevision).toBe(revision)
  expect(initial.creation?.persistence).toBeUndefined()
  if (profiled) expect(initial.creation?.executorProfile).toEqual({ id: 'first', label: 'First', strategy: 'priority', attempted: ['first'] })
  else expect(initial.creation?.executorProfile).toBeUndefined()
  if (hosted && !profiled) expect(initial.creation?.executorInvocationDigest).toBeUndefined()
  else expect(initial.creation).toMatchObject({ executorInvocationDigest: expect.stringMatching(/^[a-f0-9]{64}$/u) })
  const assertSource = (creation: typeof initial.creation) => {
    expect(creation?.createOperationId).toBe(createOperationId)
    expect(creation?.executorRevision).toBe(revision)
    expect(creation?.executorProfile).toEqual(initial.creation?.executorProfile)
    expect(creation?.executorInvocationDigest).toBe(initial.creation?.executorInvocationDigest)
  }
  expect(JSON.stringify(initial)).not.toContain(privateSecret);expect(JSON.stringify(initial)).not.toContain('executorInvocation"')
  const firstWitness = await until(async()=>{try{return await readFile(join(before.session.workspacePath,'.origin-protocol',before.run.pid+'.json'),'utf8')}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return '';throw error}},value=>Boolean(value),'original native process witness')
  expect(JSON.parse(firstWitness)).toMatchObject({ pid: before.run.pid, root: profileRoot, command: originalCommand,
    args: [...launch.args, expect.stringContaining(prompt)], sessionId: sid })
  const firstHistory=await client.sessionHistoryPage(sid,{refreshNativeSource:true}).then(page=>({page}),error=>({error:{code:error.code,message:error.message}}))
  expect(firstHistory).not.toHaveProperty('error')
  expect(JSON.stringify(firstHistory)).toContain('Original creation question')
  const native=(await client.statusAgent(sid)).session.nativeHandle!
  expect(native).toMatchObject({ providerId: launch.providerId, sessionId: 'native-' + sid })
  const readConsumers = async () => (await readFile(join(profileRoot, 'consumers.ndjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  const firstConsumers = await readConsumers()
  expect(firstConsumers.length).toBeGreaterThan(0)
  for (const read of firstConsumers) expect(read).toMatchObject({ matched: true, command: originalCommand, args: launch.args })
  // Replace the same Executor and remove its profiles. Only an ordinary Host launch follows the new registry.
  const followsRegistry = hosted && !profiled
  const updatedCommand = join(f.root, 'updated-command.mjs'), updatedArgs = ['updated-argument']
  await copyFile(originalCommand, updatedCommand)
  await chmod(updatedCommand, 0o700)
  const updated = { ...launch, command: updatedCommand, args: updatedArgs,
    env: followsRegistry ? launch.env : { ORIGIN_PROFILE_ROOT: join(f.root, 'wrong-current-profile'), ORIGIN_PRIVATE_SENTINEL: 'changed-secret' } }
  if (profiled) {
    // The other account can also start a conversation with this ID. Only the original profile owns its history.
    await mkdir(updated.env.ORIGIN_PROFILE_ROOT)
    await writeFile(join(updated.env.ORIGIN_PROFILE_ROOT, native.sessionId + '.json'), JSON.stringify({
      sid: native.sessionId, secret: updated.env.ORIGIN_PRIVATE_SENTINEL, records: []
    }))
  }
  await writeFile(configurationPath, JSON.stringify({ ...config, executors: { original: updated } }))
  const expected = followsRegistry ? updated : launch
  expect(JSON.stringify(await cli(f,['agent','history'],{hostId:'local',agentSessionId:sid,source:'native'}))).toContain('Original creation question')
  await client.writeAgent({agentSessionId:sid,expectedRun:before.session.run,data:'Original manual input',source:'user'})
  await until(()=>client.sessionHistoryPage(sid),value=>JSON.stringify(value).includes('Original manual input'),'original live input history')
  const originalOwner = f.owner
  await f.restart(); client = await f.client()
  expect(f.owner.runtimeId).toBe(originalOwner.runtimeId)
  expect(f.owner.ownerInstanceId).not.toBe(originalOwner.ownerInstanceId)
  expect((await client.statusAgent(sid)).run.pid).toBe(before.run.pid)
  expect((await client.statusAgent(sid)).session.run).toEqual(before.session.run)
  const checkActivity = async (status: typeof before) => {
    const key = { kind: 'prompt' as const, agentSessionId: sid, expectedRun: status.session.run, submissionId: 'check-profile-activity' }
    expect(await client.readAgentInputActivity(key)).toMatchObject({ state: 'idle', source: 'native-provider',
      sourceId: 'original-profile-' + status.run.pid })
  }
  if (profiled) await checkActivity(before)
  const reattached = await client.inspectAgentCreation(sid)
  if (reattached.kind !== 'agent') throw Error('Expected the reattached original creation')
  assertSource(reattached.creation)
  expect(JSON.stringify(await client.sessionHistoryPage(sid))).toContain('Original manual input')
  process.kill(before.run.pid!,'SIGKILL')
  await until(()=>client.statusAgent(sid),value=>value.run.state!=='running','original private process ended')
  const restored=await client.ensureAgentContinuity({agentSessionId:sid,expectedRun:before.session.run,operationId:'restore-original-private-source',trigger:'manual',policy:{continuationEnabled:false,reminderMode:'off'},
    ...(profiled ? { commandOverride: updated.command, args: updated.args, env: updated.env } : {}) })
  expect(restored.kind,JSON.stringify(restored)).toBe('resumed')
  const after=await client.statusAgent(sid);expect(after.run.state).toBe('running');expect(after.session.agentSessionId).toBe(sid);expect(after.session.nativeHandle).toEqual(native);expect(after.session.run).not.toEqual(before.session.run)
  expect(JSON.stringify(after)).not.toContain(privateSecret)
  assertSource(after.session.creation)
  await vi.waitFor(async()=>{
    let witness:any=null
    try{witness=JSON.parse(await readFile(join(after.session.workspacePath,'.origin-protocol',after.run.pid+'.json'),'utf8'))}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error}
    expect(witness).toMatchObject({ pid: after.run.pid, root: profileRoot, command: expected.command, sessionId: sid,
      sid: native.sessionId, args: [...expected.args, 'resume', native.sessionId] })
  },{timeout:3000})
  if (profiled) await checkActivity(after)
  expect(JSON.stringify(await client.sessionHistoryPage(sid))).toContain('Original manual input')
  await client.stopAgent(sid,after.session.run)
  const inspected=await client.inspectAgentCreation(sid).then(value=>({value}),error=>({error:{code:error.code,message:error.message}}))
  expect(inspected).not.toHaveProperty('error')
  const retired=(inspected as {value:Awaited<ReturnType<typeof client.inspectAgentCreation>>}).value
  expect(retired.kind).toBe('retired-agent');expect(JSON.stringify(retired)).not.toContain(privateSecret);expect(JSON.stringify(retired)).not.toContain('executorInvocation"')
  const retiredHistory=await client.sessionHistoryPage(sid).then(page=>({page}),error=>({error:{code:error.code,message:error.message}}))
  expect(retiredHistory).not.toHaveProperty('error');expect(JSON.stringify(retiredHistory)).toContain('Original manual input')
  if(retired.kind!=='retired-agent')throw Error('Expected the exact original retirement')
  assertSource(retired.history?.creation)
  const reopened=await client.reopenAgent({agentSessionId:sid,expectedRetiredAt:retired.observedAt,operationId:'reopen-original-private-source'})
  expect(reopened.nativeHandle).toEqual(native)
  assertSource(reopened.creation)
  expect(JSON.stringify(reopened)).not.toContain(privateSecret)
  expect(JSON.stringify(await client.sessionHistoryPage(sid))).toContain('Original manual input')
  if (profiled) {
    const restarted = await client.restartAgent({ agentSessionId: sid, expectedRun: reopened.run, operationId: 'restart-profile' })
    expect(restarted.run).not.toEqual(reopened.run)
    expect(restarted.nativeHandle).toEqual(native)
    assertSource(restarted.creation)
    const current = await client.statusAgent(sid)
    await vi.waitFor(async () => {
      const path = join(current.session.workspacePath, '.origin-protocol', current.run.pid + '.json')
      expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ command: launch.command, args: [...launch.args, 'resume', native.sessionId],
        sessionId: sid, root: profileRoot, sid: native.sessionId })
    }, { timeout: 3000 })
    await checkActivity(current)
    expect(JSON.stringify(await client.sessionHistoryPage(sid))).toContain('Original manual input')
  }
  const consumers = await readConsumers()
  expect(consumers.length).toBeGreaterThan(2)
  expect(consumers.slice(0, firstConsumers.length)).toEqual(firstConsumers)
  expect(consumers.length).toBeGreaterThan(firstConsumers.length)
  for (const read of consumers.slice(firstConsumers.length)) expect(read).toMatchObject({ matched: true, command: expected.command, args: expected.args })
  expect((await spatial.read())!.graph.tabs).toEqual(graph.tabs)
},120000)

it.each(['SDK', 'Host profile'] as const)('known partial %s invocation ignores foreign read overrides while an unknown old source stays independent',async kind=>{
  const f=await nativeHistoryFixture('claude',jsonl([{uuid:'user',type:'user',sessionId:'native-main',message:{role:'user',content:'Original private source'}}]));cleanup.push(f.close)
  const source=captureExecutorInvocation(f.session.providerId,f.session.executorId,'original-create','b'.repeat(64),{env:{ORIGINAL_PRIVATE_PROFILE:'original-value'}})!
  const saved=(await f.store.readMetadata(f.session.agentSessionId))!
  const host = kind === 'Host profile' ? { executorRevision: 'e'.repeat(64),
    executorProfile: { id: 'first', label: 'First', strategy: 'priority' as const, attempted: ['first'] } } : {}
  await f.store.compareAndSwap(saved,{...saved,creation:{createOperationId:'original-create',intentDigest:'b'.repeat(64),initialPrompt:'not-requested',executorInvocationDigest:source.digest,...host},executorInvocation:source.value})
  const provider = f.client.providers.get('claude')
  const read = vi.fn<NonNullable<typeof provider.readSessionHistoryPage>>(provider.readSessionHistoryPage!.bind(provider))
  provider.readSessionHistoryPage = read
  const metadata=vi.spyOn(f.store,'readMetadata'),observation=vi.spyOn(f.store,readSessionObservationMetadata),originalSource=vi.spyOn(f.store,'readExecutorInvocation')
  const page=await f.client.sessionHistoryPage(f.session.agentSessionId,{commandOverride:'/foreign-command',args:['foreign'],env:{ORIGINAL_PRIVATE_PROFILE:'foreign-value'}})
  expect(JSON.stringify(page)).toContain('Original private source')
  expect(read.mock.calls[0]![0]).toMatchObject({command:provider.executable,args:[],env:{ORIGINAL_PRIVATE_PROFILE:'original-value'}})
  // The pre-existing content-signing read remains one read; original-invocation lookup adds no cumulative metadata read.
  expect(metadata).not.toHaveBeenCalled();expect(observation).toHaveBeenCalledOnce();expect(originalSource).toHaveBeenCalledOnce()
  const stored=(await f.store.readMetadata(f.session.agentSessionId))!
  await f.store.compareAndSwap(stored,{...stored,executorInvocation:{...source.value,executor:{...source.value.executor,options:{env:{ORIGINAL_PRIVATE_PROFILE:'changed-value'}}}}})
  await expect(f.client.sessionHistoryPage(f.session.agentSessionId)).rejects.toMatchObject({code:'AGENT_EXECUTOR_INVOCATION_UNCONFIRMED'})
  expect(read).toHaveBeenCalledOnce();for(const control of f.controls)expect(control).not.toHaveBeenCalled()
  const damaged = (await f.store.readMetadata(f.session.agentSessionId))!
  await f.store.compareAndSwap(damaged, stored)
  expect(JSON.stringify(await f.client.sessionHistoryPage(f.session.agentSessionId))).toContain('Original private source')
  expect(read).toHaveBeenCalledTimes(2)
})

import { registerMotePreferencesIpc } from '../../desktop/src/main/mote-preferences-ipc.js'
import { afterEach, expect, it, vi } from 'vitest'
import { readFile, writeFile, mkdir, mkdtemp, rm, access, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { StatementSync } from 'node:sqlite'
import * as core from '@agentmux/core'
import { createWorkspaceLayout, createWorkbenchViewLayout } from '../../../packages/core/src/spatial-layout.js'
import { DEFAULT_MOTE_PRESENCE, effectiveMoteQuickSave, moteQuickBaseline } from '@agentmux/core/mote-preferences'
import { headlessFixture, until } from '../../../packages/core/test/helpers/headless-runtime-fixture.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { ScratchTopics } from '../src/mote-resources.js'
import { directoryIdentity, homeZoneId, SCRATCH_WORKSPACE_ID, serializeMoteQuickMode } from '../src/mote-model.js'
import { ContinuousProgressLoopManager, MAINTENANCE_RETRY_MS } from '../src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'
import { createHostMotePresence } from '../src/mote-presence.js'
import { createHostContext } from '../src/context/index.js'
import { moteScheduleInputOperationId } from '@agentmux/core/schedule-rpc'
import { motePresenceSourceId } from '@agentmux/core/mote-preferences'
import { createHostContent } from '../src/content-owner.js'
import { createHostMoteMainReader, createHostMoteDialogue } from '../src/mote-dialogue.js'
import { HostMoteQuickPreferences } from '../src/mote-quick-preferences.js'
import { MoteConnectionPreferences } from '../src/mote-connection-preferences.js'
import { MoteDialogueStore } from '@agentmux/core/mote-dialogue-store'
import { MOTE_SUPERVISION_GUIDANCE } from '@agentmux/core/mote-dialogue'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })
const loader = resolve(import.meta.dirname, 'mote-presence-node-loader.mjs')
async function cli(f: Awaited<ReturnType<typeof headlessFixture>>, method: string[], input: unknown) {
  return await new Promise<any>((yes, no) => {
    const child = spawn(process.execPath, ['--experimental-transform-types','--import',loader, resolve(import.meta.dirname,'../../../packages/core/src/agentmux.ts'),'--endpoint','unix:'+f.socketPath,...method,method[0]==='schedule'?'--data':'--input','-'], { env: f.env, stdio:['pipe','pipe','pipe'] })
    let out='',err='';child.stdout.on('data',value=>out+=value);child.stderr.on('data',value=>err+=value);child.once('error',no);child.once('close',code=>code===0 ? yes(JSON.parse(out).result) : no(new Error(err)));child.stdin.end(JSON.stringify(input))
  })
}
it('CAS role generation changes only with the complete original binding, including A→B→A', () => {
  const reference = {hostId:'local',sessionId:'a',displayWorkspaceId:'w',groupId:'g',tabId:'t',regionId:'r'}
  const base = {kind:'quick',target:{spaceId:'original-mote'},operationId:'interval-save',baseline:{defaults:{conversation:reference,conversationRevision:'original-role'},document:{revision:'original-file'}},values:{conversation:reference,presence:{enabled:true,intervalMs:3600000}}} as any
  expect(effectiveMoteQuickSave(base).conversationRevision).toBe('original-role')
  const b=effectiveMoteQuickSave({...base,operationId:'to-b',values:{conversation:{...reference,sessionId:'b'}}})
  expect(b.conversationRevision).not.toBe('original-role')
  expect(effectiveMoteQuickSave({...base,operationId:'back-to-a',baseline:{...base.baseline,defaults:b}}).conversationRevision).not.toBe(b.conversationRevision)
  expect(DEFAULT_MOTE_PRESENCE).toEqual({enabled:true,intervalMs:1800000})
})
it.each(['active','revoked'])('standing maintenance beyond the ordinary activity window checks the %s original source', async state => {
  const f=await rpcOwnerFixture(['original'],core,()=>({nativeHandle:{kind:'provider',providerId:'codex',sessionId:'native-original'}}));cleanup.push(f.close)
  const store=f.store, old=Date.now()-2*86400000, original=(await store.readMetadata('original'))!
  await store.compareAndSwap(original,{...original,createdAt:old-1000,updatedAt:Date.now(),semanticStatus:{state:'done',source:'native-hook',observedAt:old,stateEnteredAt:old},recoveryActivity:{state:'idle',sourceId:'original-native-source',nativeTurnId:'turn-old',sequence:1,hookReceiptId:'original-hook',observedAt:old,run:original.run,nativeSessionId:'native-original'}} as any)
  const inner=f.client as any; inner.kernel.status=vi.fn(async()=>({...f.run(original.run.runId),state:{type:'exited',code:1,signal:null}}))
  const witness=vi.fn(async()=>{throw new core.AgentMuxError('Exact original standing admission reached native lifecycle','STANDING_ADMITTED')})
  inner.recovery.ports.hooks.requireHookIngressOwner=witness
  // Use a real, private executable observation; no user Provider is probed or launched.
  inner.recovery.ports.providers.probeAgent=async()=>({providerId:'codex',executable:process.execPath,installed:true,capabilities:inner.providers.get('codex').catalog.capabilities})
  const source={sourceId:'private-standing-source',revision:'role-1'}
  await f.client.saveAgentFuturePromptIntent({agentSessionId:'original',intentId:'original-intent',operationId:'original-standing',expectedRun:original.run,prompt:'Internal original check.',active:true,continuitySource:source})
  await expect(f.client.ensureAgentContinuity({agentSessionId:'original',expectedRun:original.run,operationId:'omitted-trigger',standingIntent:{...source,intentId:'original-intent',operationId:'original-standing'}})).rejects.toMatchObject({code:'INVALID_CONTROL_REQUEST'})
  const automatic=await f.client.ensureAgentContinuity({agentSessionId:'original',expectedRun:original.run,operationId:'ordinary-original',trigger:'startup'})
  expect(automatic).toMatchObject({kind:'pending',reason:'idle-window-expired'})
  // A supervised pending attempt owns later observations. Exercise revocation before admission in its own Session.
  if (state === 'active') {
    await expect(f.client.ensureAgentContinuity({agentSessionId:'original',expectedRun:original.run,operationId:'standing-original',trigger:'standing-maintenance',standingIntent:{...source,intentId:'original-intent',operationId:'original-standing'},policy:{continuationEnabled:false}})).resolves.toMatchObject({
      kind:'pending', reason:'operation-unconfirmed', continuity:{ errorCode:'STANDING_ADMITTED', previousRun:original.run }
    })
    expect(witness).toHaveBeenCalledTimes(1)
  } else {
    await f.client.saveAgentFuturePromptIntent({agentSessionId:'original',intentId:'original-intent',operationId:'original-standing',expectedRun:original.run,prompt:'Internal original check.',active:false})
    await expect(f.client.ensureAgentContinuity({agentSessionId:'original',expectedRun:original.run,operationId:'revoked-original',trigger:'standing-maintenance',standingIntent:{...source,intentId:'original-intent',operationId:'original-standing'}})).rejects.toMatchObject({code:'AGENT_STANDING_INTENT_CHANGED'})
    expect(witness).not.toHaveBeenCalled()
  }
  await expect(f.client.saveAgentFuturePromptIntent({agentSessionId:'original',intentId:'original-intent',operationId:'original-standing',expectedRun:original.run,prompt:'Internal original check.',active:true,caller:f.credentials})).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})
it('actual headless Host and CLI save original preferences, share one schedule, preserve pause and native identity across owner restart', async () => {
  const prior=process.env.AGENTMUX_TEST_OWNER_ENTRY;process.env.MOTE_PRESENCE_DROP_ACK='1';process.env.AGENTMUX_TEST_OWNER_ENTRY=resolve(import.meta.dirname,'fixtures/mobile-web-host.mjs')
  let f:Awaited<ReturnType<typeof headlessFixture>>
  try {f=await headlessFixture({ownerNodeArgs:['--experimental-transform-types','--import',loader]})} finally {delete process.env.MOTE_PRESENCE_DROP_ACK;if(prior===undefined)delete process.env.AGENTMUX_TEST_OWNER_ENTRY;else process.env.AGENTMUX_TEST_OWNER_ENTRY=prior}
  cleanup.push(async()=>{try{const c=await f.client();for(const s of await c.readAgentSessions())if((await c.statusAgent(s.agentSessionId)).run.state==='running')await c.stopAgent(s.agentSessionId,s.run)}finally{await f.cleanup()}})
  process.stderr.write('[presence-stage] private Host ready\n')
  const workspace={id:SCRATCH_WORKSPACE_ID,hostId:'local',name:'Private Mote',path:join(f.root,'scratch'),kind:'folder'};await mkdir(workspace.path)
  const topics=new ScratchTopics(),topic=await topics.ensureMote(workspace,'view:presence-original')
  const configurationPath=join(f.env.AGENTMUX_STATE_DIRECTORY!,'original-configuration.json')
  const capabilityReceipt = join(f.root, 'private-main-credential.json')
  const configuration={workspaces:[workspace],executors:{codex:{providerId:'codex',label:'Private original',command:resolve(import.meta.dirname,'../../../packages/core/test/fixtures/fake-codex-cli.mjs'),args:[],env:{CODEX_HOME:join(f.root,'home'),AGENTMUX_FAKE_READY_MODE:'before',AGENTMUX_FAKE_NATIVE_RECORD:'1',AGENTMUX_FAKE_NATIVE_PRESERVE:'1',AGENTMUX_FAKE_NATIVE_RECORD_DIRECTORY:join(f.root,'native'),AGENTMUX_FAKE_NATIVE_CONTEXT:'Original private main decisions'},injectAgentMuxGuide:false}},appearance:{}}
  Object.assign(configuration.executors.codex.env, { AGENTMUX_FAKE_CAPABILITY_RECEIPT: capabilityReceipt, AGENTMUX_FAKE_CLEAN_SHUTDOWN: '1' })
  await writeFile(configurationPath,JSON.stringify(configuration));await writeFile(join(topic.physicalDirectoryPath!,'MOTE.md'),'---\nversion: 1\ndefaults:\n  executorId: codex\n  recovery: on-open\n---\nKeep original user notes.\n')
  const spaceId=directoryIdentity('local',topic.identityDirectoryPath!),zoneId=homeZoneId(spaceId),tabId='original-tab',regionId='original-region',groupId='original-group'
  const target={spaceId,zoneId,expectedResource:{hostId:'local',workspaceId:workspace.id,workspacePath:workspace.path}}
  const spatial=new core.AgentMuxSpatialStateStore(join(f.env.AGENTMUX_STATE_DIRECTORY!,'spatial-state.json'))
  const current=await spatial.read()
  await spatial.commit({expectedRevision:current?.revision??0,graph:{spaces:[{spaceId,kind:'mote',name:'Original Mote',hostId:'local',directoryPath:topic.physicalDirectoryPath!,projectId:null,topicId:topic.id}],zones:[{zoneId,workspaceId:workspace.id,kind:'home',hostId:'local',directoryPath:topic.physicalDirectoryPath!,branch:null}],bindings:[{spaceId,zoneId}],tabs:[{tabId,zoneId,workspaceId:workspace.id,name:'Main',regionIds:[regionId]}],regions:[{tabId,regionId,kind:'launcher',agentSessionId:null,runId:null,execution:null}],layouts:{[workspace.id]:createWorkspaceLayout(groupId,[tabId])},tabLayouts:{[tabId]:createWorkbenchViewLayout(regionId)},resources:{}}})
  process.stderr.write('[presence-stage] original sources ready\n')
  const rpc=await core.connectAgentMuxRpc({endpoint:{transport:'unix',path:f.socketPath}});cleanup.push(()=>rpc.dispose())
  const opened=await rpc.call('agent.open',{operationId:'original-main-create',content:{kind:'new-agent',executorId:'codex'},destination:{spaceId,zoneId,tabId,regionId},focus:false})
  const sid=opened.agent!.agentSessionId;let client=await f.client()
  const original=await until(()=>client.statusAgent(sid),value=>Boolean(value.session.nativeHandle)&&value.observation.semantic==='idle','original private main ready')
  process.stderr.write('[presence-stage] original native ready\n')
  const read=await cli(f,['space','mote','preferences','read'],{kind:'quick',target})
  expect(read.status,read.issue).toBe('ready');const baseline=moteQuickBaseline(read)!
  const conversation={hostId:'local',sessionId:sid,displayWorkspaceId:workspace.id,groupId,tabId,regionId}
  const saved=await cli(f,['space','mote','preferences','save'],{kind:'quick',target,baseline,values:{...read.defaults,conversation},destination:{kind:'occurrence',displayWorkspaceId:workspace.id,groupId,tabId,regionId},operationId:'establish-original-main'})
  expect(saved.status).toBe('saved');expect(saved.source.defaults.conversationRevision).toBeTypeOf('string')
  let last:any
  process.stderr.write('[presence-stage] main binding saved\n')
  const observed=await until(async()=>{ last=await rpc.call('space.mote.preferences.read',{kind:'quick',target});return last },value=>value.maintenance?.status==='active','Host arranged default heartbeat').catch(async error=>{throw new Error(String(error)+' '+JSON.stringify({maintenance:last?.maintenance,schedules:await rpc.call('schedule.list',{})}))})
  const schedule=observed.maintenance!.schedule!;expect(schedule.everyMs).toBe(1800000)
  process.stderr.write('[presence-stage] default schedule active\n')
  const second=await core.connectAgentMuxRpc({endpoint:{transport:'unix',path:f.socketPath}});cleanup.push(()=>second.dispose())
  expect((await second.call('schedule.list',{})).schedules.filter(v=>v.managedSource?.sourceId===schedule.managedSource!.sourceId)).toHaveLength(1)
  const calendar = await cli(f, ['schedule', 'list'], { mote: target })
  expect(calendar).toMatchObject({ moteScope: { status: 'confirmed', moteId: topic.id,
    directoryPaths: expect.arrayContaining([topic.physicalDirectoryPath]) }, schedules: [expect.objectContaining({ loopId: schedule.loopId })] })
  const catalog = await second.call('schedule.catalog', {})
  const definition = catalog.definitions.find(definition => definition.reference.scheduleId === 'dreaming-rsi')
  expect(definition).toMatchObject({ title: 'DreamingRSI', source: 'official', category: 'general' })
  const subscribed = await second.call('schedule.subscribe', { mote: { target }, definition: definition!.reference,
    timing: { everyMs: 86_400_000 }, operationId: 'original-mote-subscription' })
  const credentials = JSON.parse(await readFile(capabilityReceipt, 'utf8')) as { agentSessionId: string; capability: string }
  expect(credentials.agentSessionId).toBe(sid)
  // This Host has no application connector owner. The person can grant and inspect
  // access locally, but Main cannot borrow a role in place of an audience check.
  const ref = { subscriptionId: 'local-human-channel' }
  const source = { adapterId: 'feishu', accountId: 'ou_private', channelId: 'oc_private' }
  const granted = await rpc.call('context.subscribe', { ...ref, source, userId: 'local', target })
  expect(granted).toMatchObject({ ...ref, source, active: true })
  const controls = { ...ref, source, executable: true, delegated: false, rules: [],
    context: { receiving: true, read: 'full', retention: 'full', archive: false } }
  expect(await second.call('automation.hooks', { target })).toEqual({ hooks: [{ ...controls, enabled: false }], next: null })
  expect(await rpc.call('automation.hook', { ...ref, target, enabled: true })).toEqual({ ...controls, enabled: true })
  const privateMain = await core.connectAgentMuxRpc({endpoint:{transport:'unix',path:f.socketPath}, credentials})
  cleanup.push(()=>privateMain.dispose())
  await expect(privateMain.call('context.ls', {target})).rejects.toMatchObject({code:'CONTROL_UNAVAILABLE'})
  await expect(privateMain.call('automation.hooks', {target})).rejects.toMatchObject({code:'CONTROL_UNAVAILABLE'})
  expect(await rpc.call('context.revoke',ref)).toMatchObject({active:false})
  expect(await second.call('automation.hooks', { target })).toEqual({ hooks: [], next: null })

  const self = await runCompiledObjectCli(['--endpoint', 'unix:' + f.socketPath, 'schedule', 'list', '--self'],
    objectCliEnvironment(f.root, { AGENTMUX_AGENT_SESSION_ID: sid, AGENTMUX_AGENT_CAPABILITY: credentials.capability }))
  expect(self.code, self.stderr).toBe(0)
  expect(JSON.parse(self.stdout).result).toMatchObject({ selfScope: { target: { agentSessionId: sid }, mote: target },
    moteScope: { status: 'confirmed' }, schedules: expect.arrayContaining([
      expect.objectContaining({ loopId: schedule.loopId }),
      expect.objectContaining({ loopId: subscribed.schedule.loopId, subscription: subscribed.schedule.subscription })
    ]) })
  const handlers=new Map<string,Function>(), wrongOwner=vi.fn(async()=>{throw new Error('A quick preference cannot be sent through a connector or Renderer writer')})
  registerMotePreferencesIpc({socketPath:join(f.root,'absent-desktop-business.sock'),handleWithEvent:(channel,handler)=>{handlers.set(channel,handler)},assertTrusted:()=>{},runtime:{callOriginalCore:async(hostId:string,method:any,params:any)=>{expect(hostId).toBe('local');return await second.call(method,params)},connectionHostingTarget:wrongOwner,callConnectionHost:wrongOwner} as any})
  expect(await handlers.get('motePreferences:read')!({}, {kind:'quick',target})).toMatchObject({status:'ready',maintenance:{schedule:{loopId:schedule.loopId}}})
  const interval=await handlers.get('motePreferences:save')!({},{kind:'quick',target,baseline:moteQuickBaseline(observed),values:{...observed.defaults,presence:{enabled:true,intervalMs:3600000}},destination:{kind:'occurrence',displayWorkspaceId:workspace.id,groupId,tabId,regionId},operationId:'change-original-interval'})
  expect(wrongOwner).not.toHaveBeenCalled()
  expect(interval.status).toBe('saved');expect(interval.source.defaults.conversationRevision).toBe(saved.source.defaults.conversationRevision)
  process.stderr.write('[presence-stage] interval File saved\n')
  const changed=await until(()=>rpc.call('schedule.inspect',{scheduleId:schedule.loopId}),value=>value.schedule?.everyMs===3600000,'same schedule interval updated')
  expect(changed.schedule!.loopId).toBe(schedule.loopId)
  const retainedLegacy=await cli(f,['space','mote','preferences','read'],{kind:'quick',target})
  expect(retainedLegacy.defaults.recovery).toBe('on-open')
  const refusedLegacy=await cli(f,['space','mote','preferences','save'],{kind:'quick',target,baseline:moteQuickBaseline(retainedLegacy),values:{...retainedLegacy.defaults,recovery:'startup'},destination:{kind:'occurrence',displayWorkspaceId:workspace.id,groupId,tabId,regionId},operationId:'no-legacy-recovery-writer'})
  expect(refusedLegacy.status).toBe('refused-before-write')
  process.stderr.write('[presence-stage] same schedule updated\n')
  // Exercise the actual Host cadence and its unchanged delivery port, not an onTick stub.
  const dueMessage = 'Private exact due heartbeat consumer witness'
  const scheduled = await cli(f,['schedule','create'],{target:{hostId:'local',agentSessionId:sid,providerId:original.session.providerId,workspacePath:original.session.workspacePath},afterMs:50,prompt:dueMessage,operationId:'private-due-consumer'})
  const arrangements = await cli(f, ['schedule', 'list'], { mote: target })
  expect(arrangements.schedules).toEqual(expect.arrayContaining([
    expect.objectContaining({ loopId: schedule.loopId }),
    expect.objectContaining({ loopId: scheduled.schedule.loopId, agentSessionId: sid })
  ]))
  // A workspace schedule goes through the Thread owner. With no native queue it
  // retains this exact occurrence as unconfirmed, with no input to the original Run.
  const operationId = `scheduled/${scheduled.schedule.loopId}/${scheduled.schedule.nextCheckAt}`
  const attempted = await until(() => rpc.call('schedule.inspect', { scheduleId: scheduled.schedule.loopId }),
    value => value.schedule?.lastOutcome === 'unknown' && value.schedule.pendingCompletion?.operationId === operationId,
    'actual Host due input retained by the original Thread without delivery', 20000)
  const held = { status:'active', lastOutcome:'unknown', nextCheckAt:scheduled.schedule.nextCheckAt,
    agentSessionId:sid, lastTickId:operationId, pendingCompletion:{operationId,prompt:dueMessage} }
  expect(attempted.schedule).toMatchObject(held)
  const key = { kind:'prompt' as const, agentSessionId:sid, expectedRun:original.session.run,
    submissionId:moteScheduleInputOperationId(scheduled.schedule.loopId, scheduled.schedule.nextCheckAt) }
  const input = await until(() => client.inspectAgentInput({ key }), value => !!value?.control.waiting,
    'the scheduled Thread must reach the original Core input owner')
  expect(input).toMatchObject({ key, persistence:'confirmed',
    control:{waiting:{phase:'input-environment',reason:'original-input-unconfirmed'}} })
  expect((await client.statusAgent(sid)).run.acceptedInputBytes).toBe(original.run.acceptedInputBytes)
  expect((await cli(f,['schedule','list'],{})).schedules.find((value:any)=>value.loopId===scheduled.schedule.loopId)).toMatchObject(held)
  await rpc.call('schedule.cancel',{scheduleId:scheduled.schedule.loopId,expectedRevision:attempted.schedule!.revision!,operationId:'close-private-due-probe'})
  process.kill(original.run.pid!, 'SIGKILL')
  let nativeObserved:any=original
  const recovered=await until(async()=>{try{nativeObserved=await client.statusAgent(sid)}catch(error){if(!(error instanceof core.AgentMuxError)||error.code!=='STALE_AGENT_SESSION')throw error}return nativeObserved},value=>value.run.state==='running'&&value.session.run.runId!==original.session.run.runId&&value.observation.readiness==='ready','same Session restored by standing maintenance',30000).catch(async error=>{throw new Error(String(error)+' '+JSON.stringify({run:nativeObserved?.run,continuity:nativeObserved?.session.continuity,observation:nativeObserved?.observation,maintenance:(await rpc.call('space.mote.preferences.read',{kind:'quick',target})).maintenance}))})
  expect(recovered.session.nativeHandle).toEqual(original.session.nativeHandle)
  expect(recovered.session.continuity).toMatchObject({kind:'resumed',reason:'standing-intent',standingIntent:{revision:saved.source.defaults.conversationRevision}})
  const replay=await until(async()=>(await client.readRunReplay(recovered.session.run)).replay.map(value=>value.data).join(''),value=>value.includes('codex-restored-context:'),'original native context replay',10000)
  expect(replay).toContain('Original private main decisions')
  process.stderr.write('[presence-stage] native original restored\n')
  const refused=await cli(f,['space','mote','preferences','save'],{kind:'quick',target,baseline,values:{conversation},destination:{kind:'occurrence',displayWorkspaceId:workspace.id,groupId,tabId,regionId},operationId:'stale-original-save'})
  expect(refused.status).toBe('refused-before-write')
  await rpc.call('schedule.pause',{scheduleId:schedule.loopId,expectedRevision:changed.schedule!.revision!,operationId:'pause-original-heartbeat'})
  process.stderr.write('[presence-stage] manual schedule paused\n')
  const beforeUnknown=await rpc.call('space.mote.preferences.read',{kind:'quick',target})
  const unknown=await cli(f,['space','mote','preferences','save'],{kind:'quick',target,baseline:moteQuickBaseline(beforeUnknown),values:{...beforeUnknown.defaults,presence:{enabled:true,intervalMs:120000}},destination:{kind:'occurrence',displayWorkspaceId:workspace.id,groupId,tabId,regionId},operationId:'original-lost-file-ack'})
  expect(unknown).toMatchObject({status:'unconfirmed',operationId:'original-lost-file-ack',source:null})
  expect(await readFile(join(topic.physicalDirectoryPath!,'MOTE.md'),'utf8')).toContain('intervalMs: 120000')
  process.stderr.write('[presence-stage] unknown File ACK retained\n')
  await f.restart();client=await f.client()
  const after=await until(()=>client.statusAgent(sid),value=>value.run.state==='running','same native remains live after owner restart')
  expect(after.session.run).toEqual(recovered.session.run);expect(after.session.nativeHandle).toEqual(original.session.nativeHandle)
  const fresh=await core.connectAgentMuxRpc({endpoint:{transport:'unix',path:f.socketPath}});cleanup.push(()=>fresh.dispose())
  process.stderr.write('[presence-stage] Host restarted same Run\n')
  const retained=await until(()=>fresh.call('space.mote.preferences.read',{kind:'quick',target}),value=>value.maintenance?.status==='paused','manual pause retained')
  expect(retained.maintenance!.schedule!.loopId).toBe(schedule.loopId)
  expect((await fresh.call('schedule.inspect',{scheduleId:scheduled.schedule.loopId})).schedule).toMatchObject({status:'stopped',lastMutation:{operationId:'close-private-due-probe',action:'cancel'}})
  expect(await readFile(join(topic.physicalDirectoryPath!,'MOTE.md'),'utf8')).toContain('Keep original user notes.')
  expect(await readFile(join(topic.physicalDirectoryPath!,'MOTE.md'),'utf8')).toContain('recovery: on-open')

  // A machine shutdown can leave a clean terminal record while the Host is offline.
  const active = (await fresh.call('schedule.resume', { scheduleId: schedule.loopId,
    expectedRevision: retained.maintenance!.schedule!.revision!, operationId: 'resume-original-heartbeat' })).schedule!
  expect(active.status).toBe('active')
  await f.stopOwner()
  process.kill(after.run.pid!, 'SIGTERM')
  await until(() => {
    try { process.kill(after.run.pid!, 0); return false }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; return true }
  }, gone => gone, 'private provider shut down while the Host was offline')
  await f.restartNativeDaemon()
  await f.restart()
  client = await f.client()
  const ended = (await client.readRunReplay(after.session.run)).run
  expect(ended).toMatchObject({ state: 'exited', exitCode: 0 })
  expect(ended.exitSignal).toBeUndefined()
  const restored = await until(async () => {
    try { return await client.statusAgent(sid) }
    catch (error) { if (!(error instanceof core.AgentMuxError) || error.code !== 'STALE_AGENT_SESSION') throw error }
  }, value => value?.run.state === 'running' && value.observation.readiness === 'ready', 'original Main recovered on boot')
  expect(restored!.session.run).not.toEqual(after.session.run)
  expect(restored!.session.nativeHandle).toEqual(original.session.nativeHandle)
  expect(restored!.session.continuity).toMatchObject({ kind: 'resumed', reason: 'standing-intent',
    previousRun: after.session.run, standingIntent: { intentId: active.futureIntentId } })
  await until(async () => (await client.readRunReplay(restored!.session.run)).replay.map(value => value.data).join(''),
    output => output.includes('Original private main decisions'), 'original native context after boot')
  const boot = await cli(f, ['space', 'mote', 'preferences', 'read'], { kind: 'quick', target })
  expect(boot.maintenance).toMatchObject({ status: 'active', schedule: {
    loopId: schedule.loopId, agentSessionId: sid, futureIntentId: active.futureIntentId, status: 'active' } })
}, 120_000)

async function managedFixture(initialSaveBusy=false, retainedPrompt?: string, retainedNote?: string) {
  const f=await rpcOwnerFixture(['main','other'],core);cleanup.push(f.close)
  const configurationPath=join(f.root,'config.json');await writeFile(configurationPath,JSON.stringify({workspaces:[{id:SCRATCH_WORKSPACE_ID,hostId:'local',path:f.root}]}))
  const target={spaceId:'private-mote-space',zoneId:homeZoneId('private-mote-space'),expectedResource:{hostId:'local',workspaceId:SCRATCH_WORKSPACE_ID,workspacePath:f.root}}
  const spatial=new core.AgentMuxSpatialStateStore(join(f.root,'spatial.json'))
  await spatial.commit({expectedRevision:0,graph:{spaces:[{spaceId:target.spaceId,kind:'mote',name:'Original',hostId:'local',directoryPath:f.root,projectId:null,topicId:'original-mote'}],zones:[{zoneId:target.zoneId,workspaceId:SCRATCH_WORKSPACE_ID,kind:'home',hostId:'local',directoryPath:f.root,branch:null}],bindings:[{spaceId:target.spaceId,zoneId:target.zoneId}],tabs:[],regions:[],layouts:{},tabLayouts:{},resources:{}}})
  const current={hostId:'local',sessionId:'main',displayWorkspaceId:SCRATCH_WORKSPACE_ID,groupId:'g',tabId:'t',regionId:'r'}
  const resource={...target.expectedResource,zoneId:target.zoneId,zonePath:f.root,path:'MOTE.md'}
  const snapshot:any={target,identity:{hostId:'local',moteId:'original-mote'},status:'ready',resource,documentRevision:'original-file',roleRevision:'original-role',current,issue:null}
  const main={readCurrentMoteMain:async()=>structuredClone(snapshot),assertCurrent:async(original:any)=>{expect(original.roleRevision).toBe(snapshot.roleRevision)}}
  let enabled=true,available=true
  const files:any={read:async()=>{if(!available)throw new Error('Original private MOTE source unavailable');return {resource,result:{status:'read',document:{path:'MOTE.md',revision:'sha256:'+'0'.repeat(64),content:'---\nversion: 1\ndefaults:\n  presence:\n    enabled: '+enabled+'\n    intervalMs: 60000\n---\n'}}}}}
  let clock=100000,busy=false,outcome:'sent'|'unknown'='sent';const sent:any[]=[]
  const store=new ContinuousProgressLoopStore(join(f.root,'loops.json'))
  const make=()=>new ContinuousProgressLoopManager(store,async(loop,operationId)=>{sent.push({loop:structuredClone(loop),operationId});return outcome},()=>clock,async(loop,tickId)=>({session:{...f.client.agentSession(loop.agentSessionId),semanticStatus:{state:busy?'working':'done',source:'native-hook',observedAt:clock,stateEnteredAt:clock},futurePromptIntents:{[loop.futureIntentId!]:await f.client.readAgentFuturePromptIntent(loop.agentSessionId,loop.futureIntentId!)}},observation:{process:'running',semantic:busy?'active':'idle',readiness:'ready',stale:false},inputByte:0,tickId,now:clock}) as any,{saveFutureIntent:async(loop,active)=>{if(initialSaveBusy&&active)throw new core.AgentMuxError('The original Future Intent owner is busy with a person input.','AGENT_PROMPT_SUBMISSION_BUSY');await f.client.saveAgentFuturePromptIntent({agentSessionId:loop.agentSessionId,expectedRun:f.client.agentSession(loop.agentSessionId).run,intentId:loop.futureIntentId!,operationId:loop.creationOperationId!,prompt:loop.prompt,...(retainedNote?{agentMuxNote:retainedNote}:{}),active,continuitySource:loop.managedSource})}})
  let manager=make()
  await manager.start()
  if(retainedPrompt) await manager.call('schedule.create',{target:{hostId:'local',agentSessionId:'main',providerId:f.client.agentSession('main').providerId,workspacePath:f.root},everyMs:60000,prompt:retainedPrompt,managedSource:{sourceId:motePresenceSourceId(snapshot.identity),revision:snapshot.roleRevision},operationId:'retained-original-maintenance'})
  const contextHeartbeat = vi.fn(async (_target: typeof target, _loop: core.ContinuousProgressLoop) => true)
  let presence=createHostMotePresence({configurationPath,spatial,files,main,schedules:manager,clients:f.coreClients,contextHeartbeat})
  cleanup.push(async()=>{presence.dispose();await manager.stop()})
  await manager.check(clock);await manager.check(clock)
  return {f,snapshot,files,store,sent,target,main,contextHeartbeat,saveBusy:(value:boolean)=>initialSaveBusy=value,get presence(){return presence},get manager(){return manager},loop:()=>manager.list()[0]!,advance:()=>clock+=60000,at:(value:number)=>clock=value,filesAvailable:(value:boolean,notify=true)=>{available=value;if(notify)presence.invalidate(target)},enabled:(value:boolean)=>{enabled=value;presence.invalidate(target)},busy:(value:boolean)=>busy=value,outcome:(value:typeof outcome)=>outcome=value,async restart(){presence.dispose();await manager.stop();manager=make();presence=createHostMotePresence({configurationPath,spatial,files,main,schedules:manager,clients:f.coreClients});await manager.start();await manager.check(clock)}}
}
it('a supervision heartbeat freezes the exact original Mote input and shares the Main duties at the actual future-intent owner',async()=>{
  const f=await managedFixture(), loop=f.loop()
  expect(loop.prompt).toContain('one useful authorized action')
  expect(loop.prompt).not.toContain('\n')
  expect(loop.managedScheduleNote).toContain(MOTE_SUPERVISION_GUIDANCE)
  expect(loop.managedScheduleNote).toContain('Original Mote Space: ' + f.target.spaceId)
  expect(loop.managedScheduleNote).toContain('Original Zone: ' + f.target.zoneId)
  for (const value of Object.values(f.target.expectedResource)) expect(loop.managedScheduleNote).toContain(value)
  expect(loop.managedScheduleNote).toContain('amux space mote dialogue supervision read --help')
  expect(loop.managedScheduleNote).toContain('Check recurring schedules’ receipts without repeating their work.')
  const original=await f.f.client.readAgentFuturePromptIntent('main',loop.futureIntentId!)
  expect(original).toMatchObject({operationId:loop.creationOperationId,prompt:loop.prompt,continuitySource:loop.managedSource})
  await f.manager.check(f.advance())
  expect(f.sent).toHaveLength(1)
  expect(f.sent[0].loop).toMatchObject({agentSessionId:'main',prompt:loop.prompt,managedSource:loop.managedSource})
  expect(loop.managedScheduleNote).toContain('amux context --skill')
  expect(f.contextHeartbeat).toHaveBeenCalledWith(f.target,expect.objectContaining({
    managedSource:loop.managedSource,lastOutcome:'sent',lastInputRef:expect.objectContaining({managedSource:loop.managedSource})
  }))
})
it('a delivered supervision heartbeat reaches Context ready after commit without sending another input', async () => {
  const f = await managedFixture()
  const slow = Promise.withResolvers<void>()
  const collect = vi.fn<core.UserContextChannel['collect']>(async (_source, cursor, current) => {
    await current()
    if (!cursor) await slow.promise
    const id = cursor ? 'second' : 'first'
    return { cursor: id, more: !cursor, events: [{ id, at: 1, kind: 'text', senderId: 'user', text: 'private' }] }
  })
  const source = { adapterId: 'fixture', accountId: 'person', channelId: 'room' }
  const host = createHostContext({ path: join(f.f.root, 'context.sqlite'), configurationPath: join(f.f.root, 'config.json'),
    main: f.main, channels: [{ adapterId: source.adapterId, account: async () => source.accountId, collect }],
    agentAudience: async () => ({ assertOwnAgent: async (_home, caller) => { expect(caller.actor.id).toBe('main') } })
  })
  cleanup.push(() => host.close())
  const person = { assertCurrent: async () => {} }
  const target = f.target, subscriptionId = 'original-subscription'
  await host.owner.call('context.subscribe', { source, userId: 'local', target, subscriptionId }, person)
  await host.automationHooks.call('automation.hook', { target, subscriptionId, enabled: true }, person)
  const history = () => host.automationHooks.call('automation.history', { target, from: 0, to: Number.MAX_SAFE_INTEGER }, person)
  f.contextHeartbeat.mockImplementation(host.heartbeat)
  try {
    await f.manager.check(f.advance())
    await vi.waitFor(() => expect(collect).toHaveBeenCalledTimes(1))
    expect(f.sent).toHaveLength(1)
    expect((await history()).events).toEqual([])
  } finally { slow.resolve() }
  await vi.waitFor(async () => expect((await history()).events).toMatchObject([
    { subscriptionId, scheduleId: f.loop().loopId, submissionId: f.sent[0].operationId, through: 2 }
  ]))
  expect(collect).toHaveBeenCalledTimes(2)
  expect(f.sent).toHaveLength(1)
})
it('a skipped context check preserves the issue until a successful check on the original heartbeat', async () => {
  const f = await managedFixture()
  f.contextHeartbeat.mockRejectedValueOnce(Error('Main unavailable')).mockResolvedValueOnce(false)
  await f.manager.check(f.advance())
  const issue = f.presence.read(f.target).issue
  expect(issue).toContain('context sync')
  await f.manager.check(f.advance())
  expect(f.presence.read(f.target).issue).toBe(issue)
  const calendarIssue = new core.AgentMuxError('Check automation history and Host storage.', 'AUTOMATION_HOOK_WRITE_UNCONFIRMED')
  f.contextHeartbeat.mockRejectedValueOnce(calendarIssue)
  await f.manager.check(f.advance())
  expect(f.presence.read(f.target).issue).toBe(calendarIssue.message)
  await f.manager.check(f.advance())
  expect(f.presence.read(f.target).issue).toBeFalsy()
  expect(f.sent).toHaveLength(4)
})
it('a retained supervision heartbeat body and an unknown claim survive owner restart without adopting new guidance',async()=>{
  const retained='Original previously arranged maintenance body.', retainedNote='Original previously arranged platform context.', f=await managedFixture(false,retained,retainedNote)
  f.outcome('unknown');await f.manager.check(f.advance())
  const frozen=structuredClone(f.loop()), intent=await f.f.client.readAgentFuturePromptIntent('main',frozen.futureIntentId!)
  expect(frozen).toMatchObject({prompt:retained,status:'paused',lastOutcome:'unknown'})
  expect(f.contextHeartbeat).not.toHaveBeenCalled()
  expect(frozen.pendingCompletion?.operationId).toBe(f.sent[0].operationId)
  expect(intent?.message.systemContext).toContain(retainedNote);expect(intent?.message.systemContext).not.toContain(MOTE_SUPERVISION_GUIDANCE)
  expect(frozen.pendingCompletion?.agentMuxNote).toBe(intent!.message.systemContext)
  await f.restart()
  expect(f.loop()).toMatchObject({loopId:frozen.loopId,prompt:retained,pendingCompletion:frozen.pendingCompletion})
  expect(await f.f.client.readAgentFuturePromptIntent('main',frozen.futureIntentId!)).toEqual(intent)
  expect(f.sent).toHaveLength(1)
})
it('an unavailable original source is reobserved without a page open, file rewrite or new automatic operation',async()=>{
  const f=await managedFixture(), id=f.loop().loopId, operation=f.loop().creationOperationId
  f.filesAvailable(false);await f.manager.check(100001)
  expect(f.presence.read(f.target)).toMatchObject({status:'unconfirmed',schedule:{loopId:id}})
  // No change event: the owner reads the source again after its first retry wait.
  f.filesAvailable(true,false);await f.manager.check(100001+MAINTENANCE_RETRY_MS)
  expect(f.presence.read(f.target)).toMatchObject({status:'active',schedule:{loopId:id,creationOperationId:operation}})
  expect(f.sent).toHaveLength(0)
})
it.each([0, 1])('recovers the original Main before its next heartbeat after exit code %i without stop intent',async code=>{
  const f=await managedFixture(), original=await f.f.client.statusAgent('main')
  f.f.inner.kernel.status=vi.fn(async (id:string)=>({...f.f.run(id),state:{type:'exited',code,signal:null}}))
  const recover=vi.spyOn(f.f.client,'ensureAgentContinuity').mockResolvedValue({kind:'reattachable'} as any)
  await f.manager.check(100001)
  expect(recover).toHaveBeenCalledOnce()
  expect(recover).toHaveBeenCalledWith(expect.objectContaining({agentSessionId:'main',expectedRun:original.session.run,trigger:'standing-maintenance',standingIntent:expect.objectContaining({revision:'original-role',intentId:f.loop().futureIntentId})}))
  expect(f.sent).toHaveLength(0)
})
it('disabling the original main pauses its same arrangement and explicit reenable never silently resumes it',async()=>{
  const f=await managedFixture(), id=f.loop().loopId
  f.enabled(false);await f.manager.check(100001)
  expect(f.presence.read(f.target)).toMatchObject({status:'disabled',schedule:{loopId:id,status:'paused'}})
  f.enabled(true);await f.manager.check(100002)
  expect(f.presence.read(f.target)).toMatchObject({status:'paused',issue:'The original standing maintenance was disabled.',
    schedule:{loopId:id,status:'paused',pause:{reason:'source-disabled'}}})
  await f.manager.call('schedule.resume',{scheduleId:id,expectedRevision:f.loop().revision!,operationId:'explicit-original-resume'})
  await f.manager.check(100003)
  expect(f.loop()).toMatchObject({loopId:id,status:'active'})
  expect(f.presence.read(f.target)).toMatchObject({status:'active',schedule:{loopId:id,status:'active'}})
  expect(f.sent).toHaveLength(0)
})
it('the original scheduler defers busy input, preserves claimed unknown across restart, and never resets it on interval edits',async()=>{
  const f=await managedFixture();expect(f.loop().everyMs).toBe(60000)
  f.busy(true);await f.manager.check(f.advance());expect(f.sent).toHaveLength(0);expect(f.loop().pendingCompletion).toBeUndefined()
  f.busy(false);f.outcome('unknown');await f.manager.check(f.advance());expect(f.sent,JSON.stringify(f.loop())).toHaveLength(1)
  const claimed=structuredClone(f.loop().pendingCompletion);expect(claimed?.operationId).toBe(f.sent[0].operationId);expect(f.loop().status).toBe('paused')
  await f.manager.call('schedule.update',{ scope: 'future',scheduleId:f.loop().loopId,expectedRevision:f.loop().revision!,operationId:'paused-period-edit',everyMs:120000})
  expect(f.loop().pendingCompletion).toEqual(claimed);expect(f.loop().status).toBe('paused');expect(f.loop().everyMs).toBe(120000)
  await f.restart();expect(f.loop().pendingCompletion).toEqual(claimed);expect(f.sent).toHaveLength(1);expect(f.loop().status).toBe('paused')
})
async function idleMain() {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  cleanup.push(async () => { vi.useRealTimers() })
  return managedFixture()
}
// Core records the intention separately from the Runtime exit result.
function recordedStop(owner: Awaited<ReturnType<typeof managedFixture>>['f'], runId: string, code: number) {
  const exit = { ...owner.run(runId), state: { type: 'exited' as const, code, signal: null } }
  owner.client['stopRequestedRuns'].add(runId)
  owner.client['backfillEndedRuns']([exit])
  return exit
}

it('keeps a historical execution pause on restart and explains it using the saved cause', async () => {
  const f = await managedFixture(), original = f.loop()
  const paused = (await f.manager.call('schedule.pause', { scheduleId: original.loopId,
    expectedRevision: original.revision!, operationId: 'original-maintenance-stop' }, undefined, 'execution-ended')).schedule!
  const legacy = { ...paused, lastDecision: 'Explicitly paused.' }
  await f.store.save([legacy])
  const recover = vi.spyOn(f.f.client, 'ensureAgentContinuity')
  await f.restart()
  expect(f.presence.read(f.target)).toMatchObject({ status: 'paused', schedule: legacy,
    issue: 'Maintenance paused after the original Agent ended.' })
  expect(recover).not.toHaveBeenCalled()
  expect(f.sent).toHaveLength(0)
})

it.each(['active', 'paused', 'paused after explicit stop'])('keeps %s idle Main probes independent of maintenance history without dropping the original records', async state => {
  const pause = state === 'active' ? undefined : await faultPausedMain()
  const h = pause?.f ?? await idleMain(), { client, store, inner, run } = h.f
  const loop = h.loop(), id = loop.agentSessionId
  expect(loop.status).toBe(pause ? 'paused' : 'active')
  const intent = await client.readAgentFuturePromptIntent(id, loop.futureIntentId!)
  expect(intent).toMatchObject({ active: true, operationId: loop.creationOperationId })
  const status = vi.fn(async (runId: string) => run(runId))
  if (state === 'paused after explicit stop') status.mockResolvedValue(recordedStop(h.f, client.agentSession(id).run.runId, 0))
  inner.kernel.status = status
  let second = 1
  const tick = pause?.tick ?? ((seconds: number) => h.manager.check(h.at(100000 + seconds * 1000)))
  const measure = async (count: number) => {
    const original = (await store.readMetadata(id))!
    const history = Object.fromEntries(Array.from({ length: count }, (_, i) => {
      const operationId = 'prior-' + i
      return [operationId, { operationId, agentSessionId: id, previousRun: original.run, trigger: 'standing-maintenance',
        standingIntent: { ...loop.managedSource!, intentId: loop.futureIntentId!, operationId: loop.creationOperationId! },
        policy: { ...core.DEFAULT_AGENT_CONTINUITY_POLICY, continuationPrompt: 'Unrelated recovery body '.repeat(128) },
        kind: 'unavailable', reason: 'native-handle-unavailable', admittedAt: original.createdAt, observedAt: original.updatedAt,
        rechecks: 0, evidence: { kind: 'agent-session-store' } }] as const
    }))
    await store.compareAndSwapMetadata(original, { ...original, continuityOperations: history })
    // Warm the live registry too. Avoiding SQLite while copying cached history is still expensive.
    expect((await client.statusAgent(id)).session.continuityOperations).toEqual(history)
    status.mockClear()
    const get = vi.spyOn(StatementSync.prototype, 'get'), all = vi.spyOn(StatementSync.prototype, 'all')
    const clone = vi.spyOn(globalThis, 'structuredClone')
    try {
      await tick(++second)
      await tick(++second)
      expect.soft(status.mock.calls).toEqual([[original.run.runId], [original.run.runId]])
      const rows = [...get.mock.results, ...all.mock.results].flatMap(result =>
        result.type === 'return' && result.value ? [result.value] : [])
      const bindings = get.mock.results.filter(result => result.type === 'return' && typeof result.value?.json === 'string' &&
        JSON.parse(result.value.json).agentSessionId === id)
      expect(bindings).toHaveLength(state === 'paused after explicit stop' ? 4 : 2)
      const copies = clone.mock.calls.filter(([value]) => value && typeof value === 'object' &&
        'continuityOperations' in value && value.continuityOperations && Object.hasOwn(value.continuityOperations, 'prior-0'))
      return { bytes: Buffer.byteLength(JSON.stringify(rows)), copies: copies.length }
    } finally {
      get.mockRestore(); all.mockRestore(); clone.mockRestore()
      const reopened = new core.AgentMuxFileAgentSessionStore(store.path)
      expect((await reopened.readMetadata(id))?.continuityOperations).toEqual(history)
      expect(await reopened.readFuturePromptIntent(id, loop.futureIntentId!)).toEqual(intent)
    }
  }
  const small = await measure(1), large = await measure(48)
  if (state === 'paused after explicit stop') expect(h.presence.read(h.target)).toMatchObject({ status: 'paused', issue: expect.stringContaining('was stopped') })
  if (pause) expect(pause.recover).not.toHaveBeenCalled()
  expect(h.loop()).toEqual(loop)
  expect(h.sent).toHaveLength(pause ? 1 : 0)
  expect(inner.kernel.stop).not.toHaveBeenCalled()
  expect.soft(small.copies).toBe(0)
  expect(large).toEqual({ bytes: small.bytes, copies: 0 })
})

it('observes a replaced Main Run from durable maintenance history before probing the Runtime', async () => {
  const h = await idleMain(), { client, store, inner, run } = h.f
  const original = (await store.readMetadata('main'))!, replacement = { runId: 'replacement-run' }
  await store.compareAndSwapMetadata(original, { ...original, run: replacement,
    retiredRuns: [...original.retiredRuns, original.run], updatedAt: original.updatedAt + 1 })
  expect(client.agentSession('main').run).toEqual(original.run)
  const status = vi.fn(async (runId: string) => run(runId))
  inner.kernel.status = status
  const recover = vi.spyOn(client, 'ensureAgentContinuity')
  await h.manager.check(h.at(101000))
  expect(status.mock.calls).toEqual([[replacement.runId]])
  expect(h.presence.read(h.target)).toMatchObject({ status: 'active', issue: null })
  expect(recover).not.toHaveBeenCalled()
  expect(h.sent).toEqual([])
  expect(inner.kernel.stop).not.toHaveBeenCalled()
})

async function faultPausedMain() {
  const f = await idleMain()
  f.outcome('unknown')
  const due = f.advance(), tick = (seconds: number) => f.manager.check(f.at(due + seconds * 1000))
  await f.manager.check(due)
  const held = structuredClone(f.loop())
  expect(f.sent).toHaveLength(1)
  expect(held).toMatchObject({ status: 'paused', pause: { reason: 'input-unconfirmed' },
    pendingCompletion: { operationId: f.sent[0].operationId }, lastInputRef: { inputKey: { submissionId: f.sent[0].operationId } } })
  // Consume the schedule change while the Run is healthy, before a silent interruption.
  await tick(1)
  const { session, run } = await f.f.client.statusAgent('main')
  const recover = vi.spyOn(f.f.client, 'ensureAgentContinuity').mockResolvedValue({
    kind: 'reattachable', session, previousRun: session.run, run, evidence: { kind: 'run-running', observedAt: run.observedAt }
  })
  const reads = vi.spyOn(f.files, 'read')
  return { f, held, tick, recover, reads }
}
it.each([
  { type: 'interrupted', reason: 'daemon_restart' },
  { type: 'exited', code: 0, signal: null },
  { type: 'exited', code: 0, signal: 'SIGKILL' }
] as const)('a fault pause observes a later silent Main failure ($type) without releasing or repeating the held input', async state => {
  const { f, held, tick, recover, reads } = await faultPausedMain()
  const run = f.f.client.agentSession('main').run
  const status = vi.fn(async (id: string) => f.f.run(id))
  f.f.inner.kernel.status = status
  await tick(2); await tick(3)
  expect(status.mock.calls).toEqual([[run.runId], [run.runId]])
  expect(reads).not.toHaveBeenCalled()
  status.mockImplementation(async id => ({ ...f.f.run(id), state }))
  await tick(4)
  status.mockImplementation(async id => f.f.run(id))
  await tick(65)
  expect(recover).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    agentSessionId: 'main', expectedRun: run, trigger: 'standing-maintenance',
    standingIntent: { ...held.managedSource, intentId: held.futureIntentId, operationId: held.creationOperationId },
    policy: { continuationEnabled: false, reminderMode: 'off' }
  }))
  expect(recover.mock.calls[0]![0]).not.toHaveProperty('input')
  expect(status.mock.calls.every(([id]) => id === run.runId)).toBe(true)
  expect(f.loop()).toEqual(held)
  expect(await f.store.load([held.loopId])).toEqual([held])
  expect(f.sent).toHaveLength(1)
  expect(f.f.rawInput).not.toHaveBeenCalled()
})
it('a fault pause reports a silent user stop on the original Main without touching its held input or configuration', async () => {
  const { f, held, tick, recover, reads } = await faultPausedMain()
  const run = f.f.client.agentSession('main').run
  const paused = f.presence.read(f.target)
  const roleReads = vi.spyOn(f.main, 'readCurrentMoteMain')
  const status = vi.fn(async (id: string) => f.f.run(id))
  f.f.inner.kernel.status = status
  // Only Core knows the stop intent. The Runtime reports the same exit as a failed Run.
  status.mockResolvedValue(recordedStop(f.f, run.runId, 1))
  await tick(2)
  expect(f.presence.read(f.target)).toMatchObject({ status: 'paused', schedule: held,
    issue: 'The original Agent was stopped or its recovery was cancelled. Resume the original arrangement explicitly.' })
  await tick(3)
  const original = (await f.f.store.readMetadata('main'))!, replacement = { runId: 'resumed-main' }
  await f.f.store.compareAndSwapMetadata(original, { ...original, run: replacement,
    retiredRuns: [...original.retiredRuns, original.run], updatedAt: original.updatedAt + 1 })
  status.mockImplementation(async id => f.f.run(id))
  await tick(4)
  expect(f.presence.read(f.target)).toEqual(paused)
  expect(status.mock.calls).toEqual([[run.runId], [run.runId], [replacement.runId]])
  expect(roleReads).not.toHaveBeenCalled()
  expect(reads).not.toHaveBeenCalled()
  expect(recover).not.toHaveBeenCalled()
  expect(f.loop()).toEqual(held)
  expect(await f.store.load([held.loopId])).toEqual([held])
  expect(f.sent).toHaveLength(1)
  expect(f.f.rawInput).not.toHaveBeenCalled()
})
it('a fault pause checks the current Run when a silent exit races a maintenance history rebind', async () => {
  const { f, held, tick, recover, reads } = await faultPausedMain()
  const { store, run, inner } = f.f
  const original = (await store.readMetadata('main'))!, replacement = { runId: 'replacement-run' }
  const paused = f.presence.read(f.target)
  const status = vi.fn(async (id: string) => run(id)).mockImplementationOnce(async id => {
    await store.compareAndSwapMetadata(original, { ...original, run: replacement,
      retiredRuns: [...original.retiredRuns, original.run], updatedAt: original.updatedAt + 1 })
    return { ...run(id), state: { type: 'exited', code: 0, signal: null } }
  })
  inner.kernel.status = status
  await tick(2)
  expect(status.mock.calls).toEqual([[original.run.runId], [replacement.runId]])
  expect(f.presence.read(f.target)).toEqual(paused)
  expect(reads).not.toHaveBeenCalled()
  expect(recover).not.toHaveBeenCalled()
  expect(f.loop()).toEqual(held)
  expect(f.sent).toHaveLength(1)
})
it.each([false, true])('an active main confirms a maintenance history rebind at the final exit check (second rebind %s)', async twice => {
  const f = await idleMain(), loop = structuredClone(f.loop())
  const { client, store, run, inner } = f.f
  const original = (await store.readMetadata('main'))!
  const recover = vi.spyOn(client, 'ensureAgentContinuity')
  const status = vi.fn(async (id: string) => {
    if (id === 'C' || id === 'B' && !twice) return run(id)
    // The fast check ends A. The final check races its replacement and possibly one more.
    if (status.mock.calls.length > 1) {
      const row = (await store.readMetadata('main'))!
      await store.compareAndSwapMetadata(row, { ...row, run: { runId: id === 'B' ? 'C' : 'B' },
        retiredRuns: [...row.retiredRuns, row.run], updatedAt: row.updatedAt + 1 })
    }
    return { ...run(id), state: { type: 'exited' as const, code: 0, signal: null } }
  })
  inner.kernel.status = status
  await f.manager.check(f.at(101000))
  expect(f.loop()).toEqual(loop)
  expect(status.mock.calls).toEqual([[original.run.runId], [original.run.runId], ['B']])
  expect(f.presence.read(f.target).status).toBe(twice ? 'unconfirmed' : 'active')
  status.mockClear()
  await f.manager.check(f.at(101000 + MAINTENANCE_RETRY_MS))
  expect(status.mock.calls).toEqual([[twice ? 'C' : 'B']])
  expect(f.presence.read(f.target)).toMatchObject({ status: 'active', issue: null, schedule: loop })
  expect(recover).not.toHaveBeenCalled()
  expect(f.sent).toEqual([])
})
it.each([false, true])('a fault pause sees a cancellation committed during the original exit check without exposing maintenance history (native target %s)', async native => {
  const { f, held, tick, recover, reads } = await faultPausedMain()
  const { client, store, run, inner } = f.f
  const original = (await store.readMetadata('main'))!, observedAt = original.updatedAt + 1
  const nativeTarget = { kind: 'provider', providerId: original.providerId, sessionId: 'private-native-main' } as const
  const operationId = 'cancelled-original'
  const continuity = { operationId, agentSessionId: 'main', trigger: 'startup', previousRun: original.run,
    ...(native ? { nativeTarget } : {}), policy: core.DEFAULT_AGENT_CONTINUITY_POLICY, admittedAt: observedAt, observedAt, rechecks: 0,
    kind: 'pending', reason: 'runtime-unverified', evidence: { kind: 'run-unknown', observedAt, message: 'Not yet observed.' },
    supervision: { phase: 'paused', activeAttemptOperationId: operationId, attemptCount: 0, attemptLimit: 1,
      reason: 'runtime-unverified', observedAt } } as const
  await store.compareAndSwapMetadata(original, { ...original, ...(native ? { nativeHandle: nativeTarget } : {}), continuity,
    continuityOperations: { [operationId]: continuity }, updatedAt: observedAt })
  let outcome: string | undefined
  const ended = { ...run(original.run.runId), state: { type: 'interrupted' as const, reason: 'daemon_restart' as const } }
  const status = vi.fn(async (_id: string) => ended).mockImplementationOnce(async () => {
    outcome = (await client.controlAgentContinuity({ agentSessionId: 'main', intentOperationId: operationId,
      expectedRun: original.run, operationId: 'control-stop-1', action: 'cancel' })).receipt.outcome
    return ended
  })
  inner.kernel.status = status
  await tick(2)
  expect(outcome).toBe('cancelled')
  const supervision = (await store.readMetadata('main'))!.continuity!.supervision!
  expect(supervision.phase).toBe('cancelled')
  expect(Boolean(supervision.cancellation)).toBe(native)
  expect(recover).not.toHaveBeenCalled()
  expect(status.mock.calls).toEqual([[original.run.runId]])
  expect(f.presence.read(f.target)).toMatchObject({ status: 'paused', schedule: held, issue: expect.stringContaining('was cancelled') })
  expect(await client.observeAgentRun('main')).toEqual({ agentSessionId: 'main', run: original.run,
    state: 'interrupted', continuityCancelled: true })
  expect(reads).not.toHaveBeenCalled()
  f.presence.invalidate(f.target)
  await tick(3)
  expect(f.presence.read(f.target)).toMatchObject({ status: 'paused', schedule: held, issue: expect.stringContaining('was cancelled') })
  expect(recover).not.toHaveBeenCalled()
  expect(f.sent).toHaveLength(1)
})
it('a fault pause backs off unknown Run observations then recovers a clean exit without repeating the held input', async () => {
  const { f, held, tick, recover, reads } = await faultPausedMain()
  const status = vi.fn(async (id: string) => f.f.run(id)).mockRejectedValue(new Error('Original Run unavailable'))
  f.f.inner.kernel.status = status
  await tick(2); await tick(3); await tick(4)
  expect(status).toHaveBeenCalledTimes(3)
  expect(reads).toHaveBeenCalledTimes(2)
  expect(f.presence.read(f.target)).toMatchObject({ status: 'unconfirmed', schedule: held })
  status.mockImplementation(async id => ({ ...f.f.run(id), state: { type: 'exited', code: 0, signal: null } }))
  await tick(5)
  expect(f.presence.read(f.target)).toMatchObject({ status: 'paused', schedule: held })
  expect(recover).toHaveBeenCalledOnce()
  status.mockImplementation(async id => f.f.run(id))
  reads.mockClear()
  await tick(6); await tick(7)
  expect(reads).not.toHaveBeenCalled()
  expect(recover).toHaveBeenCalledOnce()
  expect(f.loop()).toEqual(held)
  expect(f.sent).toHaveLength(1)
})
it.each(['pause', 'cancel'] as const)('a fault pause yields to a later user %s before a silent interruption', async action => {
  const { f, held, tick, recover, reads } = await faultPausedMain()
  await f.manager.call(action === 'pause' ? 'schedule.pause' : 'schedule.cancel',
    { scheduleId: held.loopId, expectedRevision: held.revision!, operationId: 'user-' + action })
  await tick(2)
  const status = vi.fn(async (id: string) => ({ ...f.f.run(id), state: { type: 'interrupted', reason: 'daemon_restart' } }))
  f.f.inner.kernel.status = status
  reads.mockClear()
  await tick(3); await tick(4)
  expect(f.loop().status).toBe(action === 'pause' ? 'paused' : 'stopped')
  expect(status).not.toHaveBeenCalled()
  expect(reads).not.toHaveBeenCalled()
  expect(recover).not.toHaveBeenCalled()
  expect(f.sent).toHaveLength(1)
})
it('a source gap at a due occurrence keeps the heartbeat active and the next occurrence runs',async()=>{
  const f=await managedFixture(), id=f.loop().loopId, due=f.loop().nextCheckAt
  f.filesAvailable(false,false);await f.manager.check(f.at(due))
  // The gap is a service note on an active arrangement, not a pause the user has to undo.
  expect(f.loop()).toMatchObject({loopId:id,status:'active',nextCheckAt:due,lastDecision:expect.stringContaining('unconfirmed')})
  expect(f.sent).toHaveLength(0)
  f.filesAvailable(true,false);await f.manager.check(f.at(due+60000))
  expect(f.loop()).toMatchObject({loopId:id,status:'active'});expect(f.sent).toHaveLength(1)
})
it('storage recovery admits the original interrupted Main while a heartbeat input remains held', async () => {
  const f = await managedFixture(), original = await f.f.client.statusAgent('main')
  const save = f.store.save.bind(f.store)
  let diskFull = true
  vi.spyOn(f.store, 'save').mockImplementation(async records => {
    if (diskFull && records.some(record => record.lastOutcome === 'unknown')) throw Error('ENOSPC')
    await save(records)
  })
  f.outcome('unknown')
  await expect(f.manager.check(f.advance())).rejects.toThrow('ENOSPC')
  const held = f.loop()
  expect(held).toMatchObject({ status: 'paused', pause: { reason: 'input-unconfirmed' }, lastOutcome: 'unknown' })
  expect(f.sent).toHaveLength(1)
  const [{ loop: prepared, operationId }] = f.sent
  // The preparation reached disk and the input was handed off. The later ENOSPC diagnostic did not.
  expect(await f.store.load([held.loopId])).toEqual([prepared])
  expect(prepared).toMatchObject({ status: 'active', pendingCompletion: { operationId },
    lastInputRef: { inputKey: { agentSessionId: 'main', expectedRun: original.session.run, submissionId: operationId },
      futureIntent: { intentId: held.futureIntentId, occurrenceAt: held.nextCheckAt },
      definitionOperationId: held.creationOperationId, managedSource: held.managedSource } })
  expect(held).toEqual({ ...prepared, status: 'paused', pause: held.pause, lastOutcome: 'unknown', lastDecision: expect.stringContaining('ENOSPC') })
  diskFull = false
  f.f.inner.kernel.status = vi.fn(async (id: string) => f.f.run(id))
    .mockImplementationOnce(async id => ({ ...f.f.run(id), state: { type: 'interrupted', reason: 'daemon_restart' } }))
  const recover = vi.spyOn(f.f.client, 'ensureAgentContinuity').mockResolvedValue({ kind: 'resumed' } as any)
  const reopenedAt = f.at(held.nextCheckAt + 1000)
  await f.restart()
  expect(recover).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentSessionId: 'main', expectedRun: original.session.run,
    trigger: 'standing-maintenance', policy: { continuationEnabled: false, reminderMode: 'off' },
    standingIntent: { ...held.managedSource, intentId: held.futureIntentId, operationId: held.creationOperationId } }))
  expect(recover.mock.calls[0]?.[0]).not.toHaveProperty('input')
  const reopened = f.manager.inspectLoop(held.loopId)
  expect(reopened).toEqual({ ...prepared, status: 'paused', lastOutcome: 'unknown',
    pause: { reason: 'input-unconfirmed', pausedAt: reopenedAt, episodeId: expect.any(String) } })
  expect(await f.store.load([held.loopId])).toEqual([reopened])
  await f.restart()
  expect(f.manager.inspectLoop(held.loopId)).toEqual(reopened)
  const input = (await f.manager.call('schedule.inspect', { scheduleId: held.loopId })).input
  expect(input?.reference).toEqual(prepared.lastInputRef)
  expect(input).toMatchObject({ delivery: 'unconfirmed', nativeResult: { state: 'unknown' } })
  await f.manager.check(f.advance())
  expect(f.sent).toHaveLength(1)
  expect(recover).toHaveBeenCalledTimes(1)
})
it('an unconfirmed source is read again after growing waits, not on every tick',async()=>{
  const f=await managedFixture(), due=f.loop().nextCheckAt
  const reads=vi.spyOn(f.files,'read')
  f.filesAvailable(false,false)
  for(let at=due;at<due+30000;at+=1000)await f.manager.check(f.at(at))
  // Thirty one-second ticks: the due occurrence and the presence owner each retry at 1, 2, 4, 8 and 16 seconds.
  expect(reads.mock.calls.length).toBeLessThanOrEqual(12)
  expect(f.loop().status).toBe('active');expect(f.sent).toHaveLength(0)
})
it.each(['restart-stopping', 'restart-starting'] as const)('keeps the standing heartbeat while Restart is handing off its original Run (%s)', async reason => {
  const f = await managedFixture(), loop = f.loop()
  const original = (await f.f.store.readMetadata('main'))!
  const restart: core.AgentMuxContinuityOperation = {
    operationId: 'original-restart', agentSessionId: 'main', action: 'restart', trigger: 'manual',
    policy: core.normalizeAgentContinuityPolicy(), previousRun: original.run,
    admittedAt: original.updatedAt, observedAt: original.updatedAt, rechecks: 0, kind: 'starting', reason,
    evidence: { kind: 'run-unknown', observedAt: original.updatedAt, message: 'Restart admitted' }, recoveryInputs: { reminder: '', continuation: '' }
  }
  const handingOff = { ...original, continuity: restart, updatedAt: original.updatedAt + 1 }
  await f.f.store.compareAndSwapMetadata(original, handingOff)
  const recover = vi.spyOn(f.f.client, 'ensureAgentContinuity')
  f.f.inner.kernel.status = vi.fn(async (id: string) => ({ ...f.f.run(id), state: { type: 'exited', code: 0, signal: null } }))
  f.presence.invalidate(f.target)
  await f.manager.check(f.at(101000))
  expect(f.loop()).toMatchObject({ loopId: loop.loopId, status: 'active', revision: loop.revision })
  expect(f.presence.read(f.target).status).toBe('unconfirmed')
  expect(recover).not.toHaveBeenCalled()
  expect(f.sent).toHaveLength(0)
  const replacement = { runId: 'replacement-main' }
  await f.f.store.compareAndSwapMetadata(handingOff, { ...handingOff, run: replacement,
    retiredRuns: [...original.retiredRuns, original.run], updatedAt: handingOff.updatedAt + 1 })
  f.f.inner.kernel.status = vi.fn(async (id: string) => f.f.run(id))
  await f.manager.check(f.at(110000))
  expect(f.presence.read(f.target)).toMatchObject({ status: 'active', issue: null, schedule: { loopId: loop.loopId } })
  // The previous Restart cannot block standing recovery of the adopted Run.
  const { session, run } = await f.f.client.statusAgent('main')
  recover.mockResolvedValue({ kind: 'reattachable', session, previousRun: replacement, run,
    evidence: { kind: 'run-running', observedAt: run.observedAt } })
  f.f.inner.kernel.status = vi.fn(async (id: string) => ({ ...f.f.run(id), state: { type: 'exited', code: 0, signal: null } }))
  await f.manager.check(f.at(111000))
  expect(f.loop()).toMatchObject({ loopId: loop.loopId, status: 'active', revision: loop.revision })
  expect(recover).toHaveBeenCalledOnce()
  expect(recover).toHaveBeenCalledWith(expect.objectContaining({ expectedRun: replacement, trigger: 'standing-maintenance' }))
  expect(f.sent).toHaveLength(0)
})
it.each(['timer', 'change'])('an idle main retries unavailable Runtime observations on %s without losing the original Run', async wake => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  cleanup.push(async () => { vi.useRealTimers() })
  const f = await managedFixture(), loop = f.loop(), run = f.f.client.agentSession('main').run
  const recover = vi.spyOn(f.f.client, 'ensureAgentContinuity')
  const reads = vi.spyOn(f.files, 'read')
  const attempts: number[] = []
  let second = 0
  const unavailable = vi.fn(async (_id: string) => {
    attempts.push(second)
    throw new Error('Runtime observation unavailable')
  })
  f.f.inner.kernel.status = unavailable
  const tick = () => f.manager.check(f.at(100000 + second * 1000))
  for (; second < 30; second++) await tick()
  // The first failed idle probe triggers a full reconciliation. Later reads follow the original retry schedule.
  expect.soft(attempts).toEqual([0, 0, 1, 3, 7, 15])
  expect(unavailable.mock.calls.every(([id]) => id === run.runId)).toBe(true)
  expect.soft(reads).toHaveBeenCalledTimes(5)
  expect(f.presence.read(f.target)).toMatchObject({ status: 'unconfirmed', issue: expect.stringContaining('Runtime observation unavailable'),
    schedule: { loopId: loop.loopId, status: 'active', nextCheckAt: loop.nextCheckAt } })
  f.f.inner.kernel.status = vi.fn(async (id: string) => f.f.run(id))
  await f.f.client.writeAgent({ agentSessionId: 'main', expectedRun: run, data: 'healthy manual input', source: 'user' })
  expect(f.f.rawInput).toHaveBeenCalledOnce()
  if (wake === 'change') f.presence.invalidate(f.target)
  await tick()
  if (wake === 'timer') {
    expect(f.presence.read(f.target).status).toBe('unconfirmed')
    second++
    await tick()
  }
  expect(f.presence.read(f.target)).toMatchObject({ status: 'active', issue: null, schedule: { loopId: loop.loopId } })
  // No Attachment or event wakes the main when a user stops it after recovery.
  const exit = recordedStop(f.f, run.runId, 0)
  f.f.inner.kernel.status = vi.fn(async () => exit)
  second++
  await tick()
  expect(f.loop()).toMatchObject({ loopId: loop.loopId, status: 'paused', pause: { reason: 'execution-ended' } })
  expect(recover).not.toHaveBeenCalled()
  expect(f.f.inner.kernel.stop).not.toHaveBeenCalled()
  expect(f.sent).toHaveLength(0)
})
it('a held maintenance read does not prevent the next scheduler tick',async()=>{
  const f=await managedFixture(), due=f.loop().nextCheckAt
  const held=Promise.withResolvers<void>()
  const status=vi.fn(async (id:string)=>{await held.promise;return f.f.run(id)})
  f.f.inner.kernel.status=status
  const checking=f.manager.check(f.at(due))
  let second:Promise<void>|undefined
  try {
    await vi.waitFor(()=>{expect(f.sent).toHaveLength(1);expect(status).toHaveBeenCalledOnce()})
    const originalSession=f.f.client.agentSession('main')
    const added=await f.manager.call('schedule.create',{target:{hostId:'local',agentSessionId:'main',providerId:originalSession.providerId,workspacePath:originalSession.workspacePath},everyMs:60000,prompt:'Another original arrangement',operationId:'other-maintenance-independent'})
    second=f.manager.check(f.at(added.schedule.nextCheckAt))
    await vi.waitFor(()=>expect(f.sent.some(value=>value.loop.loopId===added.schedule.loopId)).toBe(true),{timeout:1000,interval:10})
    expect(status).toHaveBeenCalledOnce()
  } finally {
    held.resolve();await checking;await second
  }
})
it('a maintenance rejection reaches its caller after due work and does not pause the arrangement',async()=>{
  const f=await managedFixture(), due=f.loop().nextCheckAt
  f.presence.dispose()
  const failure=new Error('Original maintenance observation failed')
  const release=f.manager.setMaintenanceOwner({qualify:async()=>({action:'continue'}),maintain:async()=>{throw failure}})
  try {
    await expect(f.manager.check(f.at(due))).rejects.toBe(failure)
    expect(f.sent).toHaveLength(1);expect(f.loop().status).toBe('active')
  } finally { release() }
  const recovered=f.manager.setMaintenanceOwner({qualify:async()=>({action:'continue'}),maintain:async()=>{}})
  try { await expect(f.manager.check(f.at(due+60000))).resolves.toBeUndefined() }
  finally { recovered() }
})
it('a changed role generation cannot receive a due occurrence even when its Host and SID are the same', async () => {
  const f = await managedFixture(), original = f.loop()
  const updates: typeof original[] = []
  const release = f.manager.subscribe(loop => { if (loop.loopId === original.loopId) updates.push(loop) })
  f.snapshot.roleRevision = 'new-generation-same-sid'
  try {
    const due = f.advance()
    await f.manager.check(due)
    await f.manager.check(f.at(due + 1000))
  } finally { release() }
  expect(f.sent).toHaveLength(0)
  const paused = updates.find(loop => loop.status === 'paused')
  expect(paused?.pause).toMatchObject({ reason: 'source-changed', episodeId: expect.any(String) })
  const stopped = f.manager.inspectLoop(original.loopId)
  expect(stopped).toMatchObject({ status: 'stopped', managedSource: original.managedSource, pause: paused?.pause })
  expect(await f.f.client.readAgentFuturePromptIntent('main', original.futureIntentId!))
    .toMatchObject({ active: false, continuitySource: original.managedSource })
  const replacement = f.presence.read(f.target).schedule!
  expect(replacement).toMatchObject({ status: 'active', hostId: original.hostId, agentSessionId: original.agentSessionId,
    managedSource: { sourceId: original.managedSource!.sourceId, revision: f.snapshot.roleRevision } })
  expect(replacement.loopId).not.toBe(original.loopId)
  expect(await f.f.client.readAgentFuturePromptIntent('main', replacement.futureIntentId!))
    .toMatchObject({ active: true, continuitySource: replacement.managedSource })
})
it('maintenance observation failure is a service window while the original healthy manual input remains usable',async()=>{
  const f=await rpcOwnerFixture(['main'],core);cleanup.push(f.close)
  const spatial=new core.AgentMuxSpatialStateStore(join(f.root,'spatial.json'))
  const manager=new ContinuousProgressLoopManager({ claimWriter: async () => {}, releaseWriter: async () => {}, flush: async () => [], load:async()=>{throw new Error('original private schedule storage unavailable')},save:async()=>{}} as any,async()=>{throw new Error('No automatic delivery was authorized')},Date.now,async()=>{throw new Error('No observation was admitted')})
  const presence=createHostMotePresence({configurationPath:join(f.root,'config.json'),spatial,files:{read:async()=>{throw new Error('No File read was admitted')}} as any,main:{readCurrentMoteMain:async()=>{throw new Error('No role was admitted')},assertCurrent:async()=>{}},schedules:manager,clients:f.coreClients})
  cleanup.push(async()=>{presence.dispose();await manager.stop()})
  await expect(presence.start()).resolves.toBeUndefined()
  const target={spaceId:'original',zoneId:'original-home',expectedResource:{hostId:'local',workspaceId:SCRATCH_WORKSPACE_ID,workspacePath:f.root}}
  expect(presence.read(target)).toMatchObject({status:'unconfirmed',issue:expect.stringContaining('original private schedule storage unavailable')})
  await f.client.writeAgent({agentSessionId:'main',expectedRun:f.client.agentSession('main').run,data:'healthy manual input',source:'user'})
  expect(f.rawInput).toHaveBeenCalled();expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})
it.each([1,1000])('source observation copies only original managed prompts with %i unrelated arrangements',count=>{
  const scheduler=new core.ContinuousProgressScheduler()
  const loop=(id:string,sourceId:string)=>({loopId:id,hostId:'local',agentSessionId:id,providerId:'generic',workspacePath:'/private-fixture',prompt:'original prompt',intervalMs:60000,nextCheckAt:60000,status:'active',managedSource:{sourceId,revision:'original'}})
  scheduler.restore([loop('original','selected'),...Array.from({length:count},(_,i)=>loop('unrelated-'+i,'another-'+i)),loop('other-original','selected')] as any)
  const copies=vi.spyOn(globalThis,'structuredClone')
  expect(scheduler.listManaged('selected').map(value=>value.loopId)).toEqual(['original','other-original'])
  expect(copies).toHaveBeenCalledTimes(2);copies.mockClear()
  expect(scheduler.listManaged('absent')).toEqual([]);expect(copies).not.toHaveBeenCalled()
})
it('a new Mote without MOTE.md is a ready empty role for every Host reader, and an unreadable MOTE.md stays unconfirmed',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'mote-without-file-')));cleanup.push(()=>rm(root,{recursive:true,force:true}))
  const workspace={id:SCRATCH_WORKSPACE_ID,hostId:'local',name:'New Mote',path:join(root,'scratch'),kind:'folder'};await mkdir(workspace.path)
  const topic=await new ScratchTopics().ensureMote(workspace,'view:presence-without-file'),file=join(topic.physicalDirectoryPath!,'MOTE.md')
  await expect(access(file)).rejects.toMatchObject({code:'ENOENT'})
  const configurationPath=join(root,'configuration.json');await writeFile(configurationPath,JSON.stringify({workspaces:[workspace]}))
  const spaceId=directoryIdentity('local',topic.identityDirectoryPath!),zoneId=homeZoneId(spaceId)
  const target={spaceId,zoneId,expectedResource:{hostId:'local',workspaceId:workspace.id,workspacePath:workspace.path}}
  const spatial=new core.AgentMuxSpatialStateStore(join(root,'spatial.json'))
  await spatial.commit({expectedRevision:0,graph:{spaces:[{spaceId,kind:'mote',name:'New Mote',hostId:'local',directoryPath:topic.physicalDirectoryPath!,projectId:null,topicId:topic.id}],zones:[{zoneId,workspaceId:workspace.id,kind:'home',hostId:'local',directoryPath:topic.physicalDirectoryPath!,branch:null}],bindings:[{spaceId,zoneId}],tabs:[],regions:[],layouts:{},tabLayouts:{},resources:{}}})
  const files=createHostContent({configurationPath,spatial}).files!,main=createHostMoteMainReader({configurationPath,spatial,files})
  const catalog=async()=>core.spatialCatalog((await spatial.read())!.graph)
  const dialogue=createHostMoteDialogue({main,spatial,store:new MoteDialogueStore(join(root,'dialogue.sqlite')),clientForHost:()=>{throw new Error('No message owner was admitted')}})
  const manager=new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(root,'loops.json')),async()=>{throw new Error('No automatic delivery was authorized')},()=>100000,async()=>{throw new Error('No observation was admitted')})
  const presence=createHostMotePresence({configurationPath,spatial,files,main,roles:main.roles,schedules:manager,clients:()=>[]})
  cleanup.push(async()=>{presence.dispose();await manager.stop()})
  const quick=new HostMoteQuickPreferences({files,main,catalog,executors:async()=>[{id:'saved',name:'Saved',providerId:'codex'}],maintenance:value=>presence.read(value),changed:presence.invalidate})
  const connection=new MoteConnectionPreferences({files,catalog,connections:async()=>{throw new Error('No connection list was admitted')}})
  await manager.start();await manager.check(100000)
  const empty=await main.readCurrentMoteMain(target)
  expect(empty).toMatchObject({status:'ready',identity:{hostId:'local',moteId:topic.id},resource:{hostId:'local',workspaceId:SCRATCH_WORKSPACE_ID},documentRevision:null,roleRevision:expect.any(String),current:null,issue:null})
  expect(empty.resource!.path.endsWith('MOTE.md')).toBe(true)
  expect((await dialogue.read({target,kind:'main'})).main).toMatchObject({status:'ready',current:null,roleRevision:empty.roleRevision})
  const reordered = { spaceId, zoneId, expectedResource: { workspacePath: workspace.path, workspaceId: workspace.id, hostId: 'local' } }
  const read=await quick.read({kind:'quick',target:reordered})
  expect(read).toMatchObject({status:'ready',issue:null,maintenance:{status:'unbound',issue:null}});expect(read.defaults).toEqual({})
  expect(await connection.read({kind:'connection',target})).toMatchObject({status:'ready',values:{connection:null},issue:null})
  const newMain = { hostId: 'local', sessionId: 'main-in-remapped-zone', displayWorkspaceId: workspace.id,
    groupId: 'original-group', tabId: 'original-tab', regionId: 'original-region' }
  expect(main.roles.forAgent({ hostId: newMain.hostId, agentSessionId: newMain.sessionId }).issue).toBeUndefined()
  const originalTopology = (await spatial.read())!
  const mappedDirectory = join(workspace.path, 'remapped-home')
  await mkdir(mappedDirectory)
  await writeFile(join(mappedDirectory, 'MOTE.md'), serializeMoteQuickMode('', { conversation: newMain, presence: { enabled: false, intervalMs: 60000 } }))
  const mapped = await spatial.commit({ expectedRevision: originalTopology.revision, graph: { ...originalTopology.graph,
    zones: originalTopology.graph.zones.map(zone => ({ ...zone, directoryPath: mappedDirectory })) } })
  await manager.check(100001)
  const switched = main.roles.forAgent({ hostId: newMain.hostId, agentSessionId: newMain.sessionId })
  expect([...switched.targets?.values() ?? []]).toEqual([expect.objectContaining({ target, current: newMain })])
  expect(switched.issue).toBeUndefined()
  await spatial.commit({ expectedRevision: mapped.revision, graph: originalTopology.graph })
  await manager.check(100002)
  expect(main.roles.forAgent({ hostId: newMain.hostId, agentSessionId: newMain.sessionId }).targets).toBeUndefined()
  // The first unrelated save keeps the role generation reported for the absent file.
  const saved=await quick.save({kind:'quick',target:reordered,operationId:'first-executor',baseline:moteQuickBaseline(read)!,values:{executorId:'saved'},destination:{kind:'empty',displayWorkspaceId:workspace.id,groupId:'original-group'}})
  expect(saved).toMatchObject({status:'saved',source:{defaults:{executorId:'saved'}}})
  expect(await main.readCurrentMoteMain(target)).toMatchObject({status:'ready',current:null,roleRevision:empty.roleRevision})
  // A MOTE.md that exists but cannot be read as text is not an absence.
  await rm(file);await mkdir(file);presence.invalidate(target);await manager.check(100003)
  expect(await main.readCurrentMoteMain(target)).toMatchObject({status:'unconfirmed',current:null,issue:expect.stringContaining('MOTE.md could not be read')})
  expect(presence.read(target)).toMatchObject({status:'unconfirmed',issue:expect.stringContaining('MOTE.md could not be read')})
  expect(await quick.read({kind:'quick',target})).toMatchObject({status:'unconfirmed',defaults:null})
  expect(await connection.read({kind:'connection',target})).toMatchObject({status:'unconfirmed',values:null})

  const held = Promise.withResolvers<void>(), started = Promise.withResolvers<void>()
  vi.spyOn(main, 'readCurrentMoteMain').mockImplementationOnce(async () => {
    started.resolve()
    await held.promise
    return empty
  })
  presence.invalidate(target)
  const pending = manager.check(100004)
  await started.promise
  try {
    const topology = (await spatial.read())!
    await spatial.commit({ expectedRevision: topology.revision, allowEntityRemoval: true,
      graph: { ...topology.graph, spaces: [], zones: [], bindings: [] } })
    await manager.check(100005)
  } finally {
    held.resolve()
    await pending
  }
  expect(presence.read(reordered)).toEqual(presence.read(target))
  expect(presence.read(target)).toMatchObject({ status: 'unconfirmed', schedule: null,
    issue: 'The original Host maintenance observation has not completed.' })
})

it('a held main observation cannot hold another Mote on the current or later maintenance cadence',async()=>{
  const f=await managedFixture(),second={...f.target,spaceId:'private-second-mote',zoneId:'private-second-home'}
  const snapshot={...structuredClone(f.snapshot),target:second,identity:{hostId:'local',moteId:'second-mote'},resource:{...f.snapshot.resource,zoneId:second.zoneId},current:{...f.snapshot.current,sessionId:'other'}}
  vi.spyOn(f.main,'readCurrentMoteMain').mockImplementation(async target=>structuredClone(target.spaceId===second.spaceId?snapshot:f.snapshot))
  vi.spyOn(f.main,'assertCurrent').mockResolvedValue(undefined)
  const readFile=f.files.read.bind(f.files)
  vi.spyOn(f.files,'read').mockImplementation(async(input:any)=>{const value=await readFile(input);return {...value,resource:{...value.resource,zoneId:input.zoneId}}})
  const main=f.f.client.agentSession('main').run.runId,other=f.f.client.agentSession('other').run.runId
  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>()
  const status=vi.fn(async (id:string)=>{if(id===main){entered.resolve();await release.promise}return f.f.run(id)})
  f.f.inner.kernel.status=status
  f.presence.invalidate(second)
  const checking=f.manager.check(100001);await entered.promise
  try {
    await vi.waitFor(()=>expect(f.presence.read(second),JSON.stringify(f.presence.read(second))).toMatchObject({status:'active',schedule:{agentSessionId:'other'}}))
    const previous=status.mock.calls.filter(([id])=>id===other).length
    let nextCheck = 100002
    await vi.waitFor(async () => {
      await f.manager.check(nextCheck++)
      expect(status.mock.calls.filter(([id])=>id===other).length).toBeGreaterThan(previous)
      expect(status.mock.calls.filter(([id])=>id===main)).toHaveLength(1)
    })
  } finally {release.resolve();await checking}
})

it.each([false,true])('an unconfirmed standing configuration converges its original creation without resuming a user pause (paused=%s)',async paused=>{
  const f=await managedFixture(true),original=structuredClone(f.loop())
  expect(original).toMatchObject({status:'paused',lastOutcome:'unknown'})
  expect(original.pendingCompletion).toBeUndefined();expect(original.lastTickId).toBeUndefined()
  if(paused)await f.manager.call('schedule.pause',{scheduleId:original.loopId,expectedRevision:original.revision!,operationId:'explicit-pause-original-creation'})
  f.saveBusy(false);await f.manager.check(f.at(101000))
  expect(f.loop()).toMatchObject({loopId:original.loopId,creationOperationId:original.creationOperationId,status:paused?'paused':'active'})
  expect(f.manager.listManaged(original.managedSource!.sourceId)).toHaveLength(1)
  expect(f.sent).toHaveLength(0);expect(f.f.rawInput).not.toHaveBeenCalled();expect(f.f.inner.kernel.input).not.toHaveBeenCalled()
  if(!paused){
    expect(f.loop().lastOutcome).toBeUndefined()
    expect(await f.f.client.readAgentFuturePromptIntent(original.agentSessionId,original.futureIntentId!)).toMatchObject({operationId:original.creationOperationId,active:true})
  }
})

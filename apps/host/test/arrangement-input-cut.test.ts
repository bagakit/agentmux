import { afterEach, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { AgentMuxFileAgentSessionStore, DEFAULT_AGENT_CONTINUITY_POLICY, observeAgent, continuousProgressRequestDigest, type ContinuousProgressLoop } from '@agentmux/core'
import { createNativeInputCorrelation, nativeInputSourceId } from '../../../packages/core/src/native-input-correlation.js'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client.js'
import { parseAgentProgressParams, parseAgentProgressResult } from '../../../packages/core/src/agent-progress.js'
import { parseScheduleRpcParams, validateScheduleRpcResult } from '../../../packages/core/src/public-rpc-schedules.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { inspectPromptInSecondProcess } from '../../../packages/core/test/helpers/prompt-receipt-process.js'
import { ContinuousProgressLoopManager, type LoopTickHandler } from '../src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'
import { createGoalRuntime } from '../src/goal-runtime.js'
const cleanup: Array<()=>Promise<void>>=[]
afterEach(async()=>{vi.restoreAllMocks();for(const close of cleanup.splice(0).reverse())await close()})
async function fixture(ids = ['recipient']){
 const h=await rpcOwnerFixture(ids);cleanup.push(h.close)
 if(process.env.ARRANGEMENT_TEST_SOURCE_LOADS)process.env.AGENTMUX_TEST_RECEIPT_SOURCE_LOADS=process.env.ARRANGEMENT_TEST_SOURCE_LOADS
 const target={hostId:'local',agentSessionId:'recipient',providerId:'codex',workspacePath:h.root}
 const runtime=createGoalRuntime({clients:h.coreClients,checkIn:async()=>{throw Error('No check-in in fixture')}})
 const store=new ContinuousProgressLoopStore(join(h.root,'loops.json'));let now=100
 const observed=async(loop:ContinuousProgressLoop,tickId:string)=>{
  const session=h.client.agentSession('recipient'),status={state:'done' as const,source:'native-hook' as const,observedAt:1}
  const intent=loop.futureIntentId?await h.client.readAgentFuturePromptIntent('recipient',loop.futureIntentId):null
  return {session:{...session,semanticStatus:status,...(intent?{futurePromptIntents:{[loop.futureIntentId!]:intent}}:{})},
   observation:observeAgent({process:'running',status,timelineCapability:'complete-events',awaitingRequest:false,terminalCapabilityUnverified:false},now),tickId,now,inputByte:0,inputOccupied:false}
 }
 const sent:ContinuousProgressLoop[]=[]
 const manager=new ContinuousProgressLoopManager(store,async(loop)=>{sent.push(structuredClone(loop));return 'sent'},()=>now,observed,runtime)
 cleanup.push(()=>manager.stop());await manager.start()
 const cut=async(operationId:string)=>{const r=await h.store.admitRecoveryInputCut({operationId,sourceSHA256:'a'.repeat(64)});if(r.state!=='admitted')throw Error('Expected qualified cut');await Reflect.get(h.client,'registry').refresh('recipient',{runId:'run-recipient'});return r.inputEpoch}
 return {...h,sessionStore:h.store,target,runtime,store,manager,sent,cut,now:(v:number)=>{now=v}}
}
it('schedule.inspect follows the original native ACK and turn without reading unrelated recovery history', async () => {
  const f = await fixture(), store = f.sessionStore, id = f.target.agentSessionId
  const { schedule } = await f.manager.call('schedule.create', { target: f.target, everyMs: 60_000,
    prompt: 'Scheduled work', operationId: 'original-schedule' })
  f.now(schedule.nextCheckAt)
  await f.manager.check(schedule.nextCheckAt)
  const inspect = async () => (await f.manager.call('schedule.inspect', { scheduleId: schedule.loopId })).input!
  const reference = f.sent[0]!.lastInputRef!, { inputKey, futureIntent } = reference
  expect(await inspect()).toMatchObject({ reference, status: 'unconfirmed' })
  const definition = (await f.client.readAgentFuturePromptIntent(id, futureIntent.intentId))!
  const original = (await store.readMetadata(id))!, { run, providerId } = original
  const nativeHandle = { kind: 'provider', providerId, sessionId: 'original-thread' } as const
  const plan = { kind: 'native-rpc', protocolId: 'native-test', operation: 'start-or-steer', actorId: 'original-actor',
    threadId: nativeHandle.sessionId, sourceId: nativeInputSourceId({ providerId, nativeSessionId: nativeHandle.sessionId }),
    clientCorrelation: createNativeInputCorrelation(inputKey) } as const
  await store.compareAndSwapMetadata(original, { ...original, nativeHandle, promptCompletionAdmission: {
    transport: 'native', inputKey, futureIntent, operationId: inputKey.submissionId, submissionId: inputKey.submissionId,
    acknowledged: true, native: { plan, outcome: 'admitted', turnId: 'original-turn' },
    intent: { run, plan, ownerInstanceId: 'original-runtime', prompt: schedule.prompt, message: definition.message }
  } })
  const measure = async (count: number) => {
    const session = (await store.readMetadata(id))!
    const history = Object.fromEntries(Array.from({ length: count }, (_, i) => {
      const operationId = 'prior-' + i
      return [operationId, { operationId, agentSessionId: id, previousRun: run, trigger: 'startup',
        policy: DEFAULT_AGENT_CONTINUITY_POLICY, admittedAt: original.createdAt, observedAt: original.updatedAt, rechecks: 0,
        kind: 'unavailable', reason: 'native-handle-unavailable', evidence: { kind: 'agent-session-store' } }] as const
    }))
    await store.compareAndSwapMetadata(session, { ...session, continuityOperations: history })
    const get = vi.spyOn(StatementSync.prototype, 'get')
    try {
      expect(await inspect()).toMatchObject({ reference, status: 'confirmed', delivery: 'native-admitted', nativeResult: { state: 'unknown' } })
      const rows = get.mock.results.flatMap(result => result.type === 'return' && typeof result.value?.json === 'string' &&
        JSON.parse(result.value.json).agentSessionId === id ? [result.value.json] : [])
      expect(rows).toHaveLength(1)
      return Buffer.byteLength(rows[0]!)
    } finally { get.mockRestore() }
  }
  const small = await measure(1), large = await measure(48)
  const current = (await store.readMetadata(id))!
  expect(Object.keys(current.continuityOperations!)).toHaveLength(48)
  await store.compareAndSwapMetadata(current, { ...current, nativeTurnEnds: { run, providerId, nativeHandle,
    turns: { 'original-turn': { observedAt: 12345, recordId: 'original-end', endReason: 'completed' } } } })
  expect(await inspect()).toMatchObject({ reference, delivery: 'native-admitted', nativeResult: { state: 'completed', observedAt: 12345 } })
  const reopened = new AgentMuxFileAgentSessionStore(store.path)
  expect((await reopened.readPromptAdmission(id, run, inputKey.submissionId))?.nativeResult).toMatchObject({
    state: 'completed', nativeTurnId: 'original-turn', recordId: 'original-end' })
  expect((await reopened.readMetadata(id))?.continuityOperations).toEqual(current.continuityOperations)
  expect(f.sent).toHaveLength(1)
  expect(large).toBe(small)
})
it('real Host future admission keeps old activation unknown and new exact public CLI creation works through Core Store',async()=>{
 const f=await fixture(),epoch=await f.cut('first-recovery')
 const server=new AgentMuxControlServer({socketPath:join(f.root,'arrangements.sock'),coreClients:f.coreClients,schedules:f.manager,progress:{call:(m,p,c)=>f.manager.callProgress(m,p,c)}})
 cleanup.push(()=>server.stop());await server.start()
 const rpc=await connectAgentMuxRpc({endpoint:{transport:'unix',path:server.path}});cleanup.push(()=>rpc.dispose())
 const stale={target:f.target,everyMs:60_000,prompt:'original retained body',operationId:'old-before-cut'}
 await expect(rpc.call('schedule.create',stale)).rejects.toMatchObject({code:'AGENT_PROMPT_INPUT_UNCONFIRMED'})
 expect(f.inner.kernel.input).not.toHaveBeenCalled()
 const request={target:f.target,everyMs:60_000,prompt:'new independent body',operationId:'new-after-cut',inputEpoch:epoch}
 const loader=fileURLToPath(new URL('../../../packages/core/test/helpers/prompt-receipt-source-loader.mjs',import.meta.url)),cli=fileURLToPath(new URL('../../../packages/core/src/agentmux.ts',import.meta.url))
 async function run(args:string[],input:unknown){return new Promise<{code:number|null,stdout:string,stderr:string}>((resolve,reject)=>{const cp=import('node:child_process').then(({spawn})=>{const child=spawn(process.execPath,['--no-warnings','--experimental-loader',loader,cli,'--endpoint','unix://'+server.path,...args],{env:process.env,stdio:['pipe','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',v=>stdout+=v);child.stderr.on('data',v=>stderr+=v);child.on('error',reject);child.on('close',code=>resolve({code,stdout,stderr}));child.stdin.end(JSON.stringify(input));});void cp})}
 const result=await run(['schedule','create','--data','-'],request)
 expect(result.code,result.stderr).toBe(0)
 const record=JSON.parse(result.stdout).result.schedule as ContinuousProgressLoop
 expect(record.inputEpoch).toBe(epoch)
 expect(await f.client.readAgentFuturePromptIntent('recipient',record.futureIntentId!)).toMatchObject({active:true,inputEpoch:epoch,operationId:request.operationId})
 await expect(rpc.call('schedule.create',{...request,inputEpoch:'another-cut'})).rejects.toMatchObject({code:'SCHEDULE_OPERATION_CONFLICT'})
 const progress=await run(['agent','progress','create','--data','-'],{target:f.target,intervalMs:60_000,prompt:'independent progress',operationId:'progress-new',inputEpoch:epoch})
 expect(progress.code,progress.stderr).toBe(0);expect(JSON.parse(progress.stdout).result.loop.inputEpoch).toBe(epoch)
 const coldCode = "import{DatabaseSync}from'node:sqlite';const db=new DatabaseSync(process.argv[1],{readOnly:true});try{process.stdout.write(JSON.stringify(db.prepare('SELECT body FROM arrangements ORDER BY position').all().map(row=>JSON.parse(row.body))))}finally{db.close()}"
 const cold=await promisify(execFile)(process.execPath,['--input-type=module','-e',coldCode,join(f.root,'loops.json')])
 expect(JSON.parse(cold.stdout)).toEqual(await f.store.load())
 // Real Host submit facade -> Client -> Provider -> original Store, only Native leaf controlled.
 await expect(f.runtime.submitPrompt({kind:'agent',...f.target,run:{runId:'run-recipient'}},'new manual body','fresh-native-proof',{expectedRun:{runId:'run-recipient'},inputEpoch:epoch,admissionIntent:{kind:'manual-actor'}},undefined,{execution:'immediate'})).resolves.toBeDefined()
 for(const value of Reflect.get(f.client,'inputWaitingRecipients').values())await value.pending
 const key={kind:'prompt' as const,agentSessionId:'recipient',expectedRun:{runId:'run-recipient'},submissionId:'fresh-native-proof'}
 const admission=await f.sessionStore.readPromptAdmission('recipient',key.expectedRun,key.submissionId)
 expect(admission?.admission?.acknowledged).toBe(true);expect(f.inner.kernel.input).toHaveBeenCalled()
 const proof=await inspectPromptInSecondProcess(f.root,key)
 expect(proof.readback.record).toEqual(admission)
})
it.each([undefined,'earlier-cut'])('old automatic progress (%s) never captures fresh epoch, while a new explicit arrangement can run',async old=>{
 const f=await fixture(),epoch=await f.cut('restore-auto')
 const oldRecord={...f.target,loopId:'retained-loop',intervalMs:60_000,prompt:'original body',status:'active' as const,nextCheckAt:100,...(old===undefined?{}:{inputEpoch:old})}
 await f.manager.stop()
 const persisted = new ContinuousProgressLoopStore(join(f.root,'loops.json'));await persisted.save([oldRecord])
 const manager=new ContinuousProgressLoopManager(persisted,async loop=>{f.sent.push(loop);return 'sent'},()=>100,async(loop,tickId)=>{
  const session=f.client.agentSession('recipient'),status={state:'done' as const,source:'native-hook' as const,observedAt:1}
  return{session:{...session,semanticStatus:status},observation:observeAgent({process:'running',status,timelineCapability:'complete-events',awaitingRequest:false,terminalCapabilityUnverified:false},100),now:100,tickId,inputByte:0,inputOccupied:false}
 })
 cleanup.push(()=>manager.stop());await manager.start();await manager.check(100)
 expect(f.sent).toEqual([]);expect(manager.list()[0]).toMatchObject({loopId:'retained-loop',prompt:oldRecord.prompt,status:'paused',lastOutcome:'unknown'})
 expect(manager.list()[0]?.inputEpoch).toBe(old)
 await manager.resume('retained-loop');await manager.check(100)
 expect(f.sent).toEqual([]);expect(manager.list()[0]?.lastOutcome).toBe('unknown')
 await manager.stopLoop('retained-loop')
 const created=await manager.callProgress('agent.progress.create',{target:f.target,intervalMs:60_000,prompt:'fresh explicit',operationId:'fresh-loop',inputEpoch:epoch},{principal:{kind:'user',id:'human'}})
 if (!('loop' in created)) throw Error('Expected new progress')
 await manager.checkNow(created.loop.loopId)
 expect(f.sent).toHaveLength(1);expect(f.sent[0]!.pendingCompletion?.condition?.inputEpoch).toBe(epoch)
 expect((await persisted.load()).find(x=>x.loopId==='retained-loop')?.inputEpoch).toBe(old)
})
it('current-cut pause/resume keeps the original progress epoch and operation; ordinary never-restored absence stays usable',async()=>{
 const f=await fixture()
 for(const restored of [false,true]){
  const inputEpoch=restored?await f.cut('same-cut'):undefined
  const result=await f.manager.callProgress('agent.progress.create',{target:f.target,intervalMs:60_000,prompt:'same cut',operationId:'create-'+String(inputEpoch),...(inputEpoch===undefined?{}:{inputEpoch})},{principal:{kind:'user',id:'human'}})
  if (!('loop' in result)) throw Error('Expected new progress')
  await f.manager.pause(result.loop.loopId);await f.manager.resume(result.loop.loopId);await f.manager.checkNow(result.loop.loopId)
  expect(f.sent.at(-1)?.pendingCompletion?.condition?.inputEpoch).toBe(inputEpoch)
  await f.manager.stopLoop(result.loop.loopId)
 }
 expect(f.sent).toHaveLength(2)
})
it('public request and result codecs keep the original epoch and reject rewritten receipts',async()=>{
 const f=await fixture(),inputEpoch=await f.cut('codecs')
 const request={target:f.target,afterMs:60_000,prompt:'body',operationId:'codec-schedule',inputEpoch}
 expect(parseScheduleRpcParams('schedule.create',request)).toEqual(request)
 const receipt=await f.manager.call('schedule.create',request)
 expect(validateScheduleRpcResult('schedule.create',receipt,request)).toEqual(receipt)
 expect(()=>validateScheduleRpcResult('schedule.create',{...receipt,schedule:{...receipt.schedule,inputEpoch:'wrong'}},request)).toThrow()
 const taskSource={root:f.root,ownerId:'original-feature',readerPath:join(f.root,'reader.sh')}
 const p={target:f.target,intervalMs:60_000,prompt:'progress',operationId:'codec-progress',inputEpoch,taskSource}
 expect(parseAgentProgressParams('agent.progress.create',p)).toEqual(p)
 const result=await f.manager.callProgress('agent.progress.create',p,{principal:{kind:'user',id:'human'}})
 expect(parseAgentProgressResult('agent.progress.create',result,p)).toEqual(result)
 if (!('loop' in result)) throw Error('Expected new progress')
 const read=(loop:ContinuousProgressLoop)=>parseAgentProgressResult('agent.progress.create',{...result,loop},p)
 const {inputEpoch:_,...missingEpoch}=result.loop
 const {taskSource:__,...missingSource}=result.loop
 expect(result.loop.creationRequestDigest).toBeDefined()
 expect(()=>read({...result.loop,taskSource:{readerPath:taskSource.readerPath,ownerId:taskSource.ownerId,root:f.root}})).not.toThrow()
 for(const loop of [missingEpoch,{...result.loop,inputEpoch:'wrong'},missingSource,{...result.loop,taskSource:{...taskSource,ownerId:'other'}}])
  expect.soft(()=>read(loop)).toThrow(expect.objectContaining({code:'CONTROL_PROTOCOL_ERROR'}))
})
it('public progress creation keeps its original request after transfer to another input epoch', async () => {
  const f = await fixture(['recipient', 'successor']), inputEpoch = await f.cut('original-cut')
  const { createAutomationAgentOwner } = await import('../src/automation-owner.js')
  const owner = createAutomationAgentOwner(() => f.client)
  f.manager.setAutomationAgentOwner(owner)
  const request = { target: f.target, intervalMs: 60_000, prompt: 'Original arrangement', operationId: 'transfer-progress', inputEpoch,
    taskSource: { root: f.root, ownerId: 'original-feature', readerPath: join(f.root, 'reader.sh') } }
  const create = (params = request) => f.manager.callProgress('agent.progress.create', params, { principal: { kind: 'user', id: 'human' } })
  const created = await create()
  if (!('loop' in created)) throw Error('Expected new progress')
  const { loop } = created
  const successorEpoch = await f.cut('successor-cut')
  expect(successorEpoch).not.toBe(inputEpoch)
  const transfer = await f.manager.takeoverAutomation({ operationId: 'handoff', sourceSessionId: f.target.agentSessionId,
    recipientSessionId: 'successor' }, { assertCurrent: async () => {} })
  expect(transfer?.arrangementIds).toEqual([loop.loopId])
  const [moved] = f.manager.list()
  expect(moved).toMatchObject({ loopId: loop.loopId, originalAutomationTarget: f.target, agentSessionId: 'successor',
    inputEpoch: successorEpoch, creationRequestDigest: loop.creationRequestDigest, taskSource: request.taskSource })
  const creationReceipt = { target: request.target, operationId: request.operationId, requestDigest: continuousProgressRequestDigest(request) }
  const evidence = { creationReceipt, diskDurability: 'confirmed' as const }
  await expect.soft(create()).resolves.toEqual(evidence)
  for (const wrong of [{ ...creationReceipt, requestDigest: '0'.repeat(64) }, { ...creationReceipt, operationId: 'another' },
    { ...creationReceipt, target: { ...f.target, agentSessionId: 'other' } }, { ...creationReceipt, prompt: 'private' }]) {
    expect(() => parseAgentProgressResult('agent.progress.create', { ...evidence, creationReceipt: wrong }, request)).toThrow()
  }
  expect.soft(() => parseAgentProgressResult('agent.progress.create', { loop: moved, diskDurability: 'confirmed' }, request)).toThrow()
  await expect(create({ ...request, inputEpoch: successorEpoch })).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'progress.sock'), coreClients: f.coreClients,
    progress: { call: (method, params, context) => f.manager.callProgress(method, params, context) } })
  cleanup.push(() => server.stop())
  await server.start()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanup.push(() => rpc.dispose())
  const original = { target: f.target, operationId: request.operationId }
  const successor = { ...f.target, agentSessionId: 'successor' }
  const edit = { target: successor, expectedLoop: moved!, loopId: loop.loopId, prompt: 'Successor instructions',
    intervalMs: 120_000, operationId: 'successor-edit' }
  const { loop: edited } = await rpc.call('agent.progress.update', edit)
  expect((await rpc.call('agent.progress.list', { target: successor, operationId: edit.operationId })).loops).toEqual([edited])
  expect((await rpc.call('agent.progress.list', { target: f.target })).loops).toEqual([])
  expect((await rpc.call('agent.progress.list', { target: f.target, operationId: edit.operationId })).loops).toEqual([])
  const agent = await f.manager.callProgress('agent.progress.list', original, { caller: f.credentials, principal: { kind: 'user', id: 'human' } })
  expect(agent.loops).toEqual([])
  expect(agent.creationReceipt).toBeUndefined()
  expect(() => parseAgentProgressResult('agent.progress.list', { loops: [], creationReceipt }, { target: f.target })).toThrow()
  expect(() => parseAgentProgressResult('agent.progress.list', { loops: [edited] }, original)).toThrow()
  expect(() => parseAgentProgressResult('agent.progress.list', { loops: [], creationReceipt: { ...creationReceipt, requestDigest: 'invalid' } }, original)).toThrow()
  await expect(rpc.call('agent.progress.action', { target: f.target, expectedLoop: edited, loopId: loop.loopId,
    action: 'pause', operationId: 'former-owner-pause' })).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  const writes = vi.spyOn(f.store, 'save')
  const reads = vi.spyOn(f.store, 'load')
  await expect.soft(rpc.call('agent.progress.list', original)).resolves.toEqual({ loops: [], creationReceipt })
  expect.soft(reads.mock.calls).toEqual([[[loop.loopId], request.operationId]])
  await expect.soft(rpc.call('agent.progress.create', request)).resolves.toEqual(evidence)
  await expect(rpc.call('agent.progress.create', { ...request, prompt: edited.prompt, intervalMs: edited.intervalMs }))
    .rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  vi.spyOn(owner, 'readScope').mockRejectedValue(Error('Current Agent unavailable'))
  await expect.soft(rpc.call('agent.progress.list', original)).resolves.toEqual({ loops: [], creationReceipt })
  await expect.soft(rpc.call('agent.progress.create', request)).resolves.toEqual(evidence)
  const device = { principal: { kind: 'device' as const, id: 'controller' } }
  await expect(f.manager.callProgress('agent.progress.list', original, device)).resolves.toEqual({ loops: [], creationReceipt })
  await expect(f.manager.callProgress('agent.progress.list', original, { ...device, assertCurrent: async () => { throw Error('Revoked') } })).rejects.toThrow('Revoked')
  await expect(f.manager.callProgress('agent.progress.list', original, { caller: f.credentials, ...device })).rejects.toThrow('Current Agent unavailable')
  await expect(f.manager.callProgress('agent.progress.list', { target: successor }, device)).rejects.toThrow('Current Agent unavailable')
  await expect(create({ ...request, prompt: edited.prompt })).rejects.toThrow()
  await expect(create({ ...request, operationId: 'other' })).rejects.toThrow('Current Agent unavailable')
  expect(writes).not.toHaveBeenCalled()
  expect(f.sent).toEqual([])
})
it.each(['unavailable', 'rebound'])('original progress creation stays private when the final Agent scope is %s', async state => {
  const f = await fixture()
  const { createAutomationAgentOwner } = await import('../src/automation-owner.js')
  const owner = createAutomationAgentOwner(() => f.client)
  f.manager.setAutomationAgentOwner(owner)
  const person = { principal: { kind: 'user' as const, id: 'human' } }
  const target = f.target, operationId = 'original'
  const request = { target, operationId, prompt: 'Original work', intervalMs: 60_000 }
  await f.manager.callProgress('agent.progress.create', request, person)
  const creationReceipt = { target, operationId, requestDigest: continuousProgressRequestDigest(request) }
  const live = owner.readScope.bind(owner)
  const fail = () => {
    const scope = vi.spyOn(owner, 'readScope').mockImplementationOnce(live)
    if (state === 'rebound') scope.mockResolvedValueOnce(undefined)
    else scope.mockRejectedValueOnce(Error('Lost current Agent identity'))
  }
  const writes = vi.spyOn(f.store, 'save')
  fail()
  await expect.soft(f.manager.callProgress('agent.progress.list', { target, operationId }, person)).resolves.toEqual({ loops: [], creationReceipt })
  fail()
  await expect.soft(f.manager.callProgress('agent.progress.create', request, person)).resolves.toEqual({ creationReceipt, diskDurability: 'confirmed' })
  fail()
  await expect(f.manager.callProgress('agent.progress.list', { target, operationId }, { ...person, assertCurrent: async () => { throw Error('Revoked') } })).rejects.toThrow('Revoked')
  expect(writes).not.toHaveBeenCalled()
})
it('progress creation serializes one operation across competing targets', async () => {
  const f = await fixture(['recipient', 'other'])
  const person = { principal: { kind: 'user' as const, id: 'human' } }
  const create = (agentSessionId: string) => f.manager.callProgress('agent.progress.create', {
    target: { ...f.target, agentSessionId }, operationId: 'one-creation', intervalMs: 60_000, prompt: 'Once'
  }, person)
  const gate = Promise.withResolvers<void>()
  const observation = vi.spyOn(f.manager as unknown as { observe(): Promise<void> }, 'observe').mockReturnValue(gate.promise)
  const concurrent = Promise.allSettled([create('recipient'), create('other')])
  await vi.waitFor(() => expect(observation).toHaveBeenCalled())
  gate.resolve()
  const [first, second] = await concurrent
  expect(first.status).toBe('fulfilled')
  expect(second).toMatchObject({ status: 'rejected', reason: { code: 'CONTROL_REQUEST_CONFLICT' } })
  expect(observation).toHaveBeenCalledTimes(1)
  await expect(create('other')).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(await f.store.load()).toHaveLength(1)
})
it.each(['progress', 'managed'])('progress creation competes with a managed operation while %s is waiting', async waiting => {
  const f = await fixture(['recipient', 'other'])
  const gate = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>()
  const pause = () => { entered.resolve(); return gate.promise }
  if (waiting === 'progress') vi.spyOn(f.manager as unknown as { observe(): Promise<void> }, 'observe').mockImplementationOnce(pause)
  const person = { principal: { kind: 'user' as const, id: 'human' } }, operationId = 'one-creation'
  const progress = () => f.manager.callProgress('agent.progress.create', {
    target: f.target, operationId, intervalMs: 60_000, prompt: 'Original'
  }, person)
  const managed = () => f.manager.call('schedule.create', {
    target: { ...f.target, agentSessionId: 'other' }, operationId,
    prompt: 'Managed work', everyMs: 60_000, managedSource: { sourceId: 'fixture', revision: 'one' }
  }, { ...person, ...(waiting === 'managed' ? { assertCurrent: pause } : {}) })
  const delayed = waiting === 'progress' ? progress : managed
  const pending = delayed()
  await entered.promise
  try { await (waiting === 'progress' ? managed() : progress()) }
  finally { gate.resolve() }
  const conflict = { code: waiting === 'progress' ? 'CONTROL_REQUEST_CONFLICT' : 'SCHEDULE_OPERATION_CONFLICT' }
  await expect(pending).rejects.toMatchObject(conflict)
  await expect(delayed()).rejects.toMatchObject(conflict)
  expect(await f.store.load()).toHaveLength(1)
})
it.each(['pause', 'stop'] as const)('late tick keeps the settled %s after a lost reply without repeating delivery', async action => {
  const f = await fixture()
  const target = f.target, person = { principal: { kind: 'user' as const, id: 'human' } }
  const created = await f.manager.callProgress('agent.progress.create', { target, operationId: 'create', prompt: 'Original', intervalMs: 60_000 }, person)
  if (!('loop' in created)) throw Error('Expected new progress')
  const loopId = created.loop.loopId, operationId = 'control'
  const release = Promise.withResolvers<void>(), sent = Promise.withResolvers<void>()
  const deliver = vi.spyOn(f.manager as unknown as { onTick: LoopTickHandler }, 'onTick').mockImplementationOnce(async (_loop, _id, _current, _signal, mark) => {
    mark!(); sent.resolve(); await release.promise
    return 'sent'
  })
  const ticking = f.manager.checkNow(loopId)
  await sent.promise
  const request = { target, operationId, action, loopId, expectedLoop: f.manager.inspectLoop(loopId)! }
  const run = () => f.manager.callProgress('agent.progress.action', request, person)
  const read = async () => (await f.manager.callProgress('agent.progress.list', { target, operationId }, person)).loops[0]
  const save = f.store.save.bind(f.store)
  const writes = vi.spyOn(f.store, 'save').mockImplementationOnce(async records => { await save(records); throw Error('Lost reply') })
  const reads = vi.spyOn(StatementSync.prototype, 'get')
  const settled = { status: action === 'pause' ? 'paused' : 'stopped', lastMutation: { action, operationId, phase: 'settled' } }
  try {
    await expect(run()).rejects.toThrow('Lost reply')
    expect(reads.mock.calls.some(args => Object.is(args[0], loopId))).toBe(false)
    expect(await read()).toMatchObject(settled)
    reads.mockClear()
  } finally { release.resolve(); await ticking }
  expect(reads.mock.calls.filter(args => Object.is(args[0], loopId))).toHaveLength(1)
  const saved = await read()
  expect(saved).toMatchObject({ ...settled, lastOutcome: 'sent' })
  writes.mockClear()
  expect((await run()).loop).toEqual(saved)
  expect(await new ContinuousProgressLoopStore(join(f.root, 'loops.json')).load([loopId])).toEqual([saved])
  expect(writes).not.toHaveBeenCalled()
  if (action === 'pause') {
    writes.mockImplementationOnce(async records => { await save(records); throw Error('Lost preparation') })
    await expect(f.manager.callProgress('agent.progress.action', { ...request, expectedLoop: saved!, action: 'resume' }, person))
      .rejects.toThrow('Lost preparation')
    await expect(read()).resolves.toMatchObject({ lastMutation: { operationId, action: 'resume', phase: 'prepared', expectedRevision: saved!.revision } })
  }
  expect(deliver).toHaveBeenCalledTimes(1)
})
it.each(['pause', 'stop', 'resume', 'check'] as const)('original progress action %s keeps a saved settlement after a lost reply', async action => {
  const f = await fixture()
  const person = { principal: { kind: 'user' as const, id: 'human' } }
  const target = f.target
  const created = await f.manager.callProgress('agent.progress.create', { target, operationId: 'create', intervalMs: 60_000, prompt: 'Original' }, person)
  if (!('loop' in created)) throw Error('Expected new progress')
  const loopId = created.loop.loopId
  const expectedLoop = action === 'resume' ? await f.manager.pause(loopId) : created.loop
  const operationId = 'lost-reply'
  const request = { target, loopId, expectedLoop, operationId, action }
  const save = f.store.save.bind(f.store)
  const writes = vi.spyOn(f.store, 'save').mockImplementation(async records => {
    await save(records)
    const mutation = records[0]?.lastMutation
    if (mutation?.action === action && mutation.phase === 'settled') throw Error('Lost reply')
  })
  const run = () => f.manager.callProgress('agent.progress.action', request, person)
  const read = async () => (await f.manager.callProgress('agent.progress.list', { target, operationId }, person)).loops
  await expect(run()).rejects.toThrow('Lost reply')
  const [saved] = await read()
  expect(saved?.lastMutation).toMatchObject({ action, operationId, phase: 'settled' })
  writes.mockClear()
  const count = f.sent.length
  await expect.soft(run()).resolves.toMatchObject({ loop: saved, diskDurability: 'confirmed' })
  expect(await read()).toEqual([saved])
  expect(await new ContinuousProgressLoopStore(join(f.root, 'loops.json')).load([loopId])).toEqual([saved])
  expect(writes).not.toHaveBeenCalled()
  expect(f.sent).toHaveLength(count)
})
it('original progress lookup retains a matching action on another loop with the same operation ID', async () => {
  const f = await fixture(), target = f.target
  const person = { principal: { kind: 'user' as const, id: 'human' } }
  const create = async (operationId: string) => {
    const result = await f.manager.callProgress('agent.progress.create', { target, operationId, intervalMs: 60_000, prompt: 'Saved work' }, person)
    if (!('loop' in result)) throw Error('Expected new progress')
    return result.loop
  }
  const a = await create('shared-op')
  const { loop: stopped } = await f.manager.callProgress('agent.progress.action', { target, loopId: a.loopId, expectedLoop: a,
    operationId: 'stop-first', action: 'stop' }, person)
  const b = await create('next')
  const { loop: paused } = await f.manager.callProgress('agent.progress.action', { target, loopId: b.loopId, expectedLoop: b,
    operationId: 'shared-op', action: 'pause' }, person)
  const result = await f.manager.callProgress('agent.progress.list', { target, operationId: 'shared-op' }, person)
  expect(result.loops).toEqual([stopped, paused])
})
it('original progress lookup uses the saved action while a replacement is queued or fails', async () => {
  const f = await fixture(), target = f.target
  const person = { principal: { kind: 'user' as const, id: 'human' } }
  const created = await f.manager.callProgress('agent.progress.create', { target, operationId: 'create', prompt: 'Original', intervalMs: 60_000 }, person)
  if (!('loop' in created)) throw Error('Expected new progress')
  const update = (expectedLoop: ContinuousProgressLoop, operationId: string) => f.manager.callProgress('agent.progress.update',
    { target, loopId: expectedLoop.loopId, expectedLoop, operationId, prompt: operationId, intervalMs: 60_000 }, person)
  const read = async (operationId?: string) => (await f.manager.callProgress('agent.progress.list', operationId === undefined ? { target } : { target, operationId }, person)).loops
  const { loop: saved } = await update(created.loop, 'saved')
  const writer = f.store as unknown as { commit(...args: unknown[]): Promise<void> }
  const commit = writer.commit.bind(writer)
  const earlier = Promise.withResolvers<void>(), started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const write = vi.spyOn(writer, 'commit')
    .mockImplementationOnce(async (...args) => { await earlier.promise; await commit(...args) })
    .mockImplementationOnce(async () => { started.resolve(); await release.promise; throw Error('Storage unavailable') })
  const saves = vi.spyOn(f.store, 'save')
  const first = f.store.save([saved]), next = update(saved, 'replacement')
  await vi.waitFor(() => expect(saves).toHaveBeenCalledTimes(2))
  earlier.resolve()
  await first
  await started.promise
  try {
    expect.soft(await read('saved')).toEqual([saved])
    expect(await read('replacement')).toEqual([])
    expect((await read())[0]?.lastMutation?.operationId).toBe('replacement')
  } finally { release.resolve() }
  await expect(next).rejects.toThrow('Storage unavailable')
  write.mockRestore()
  expect.soft(await read('saved')).toEqual([saved])
  expect(await read('replacement')).toEqual([])
  expect(await f.store.flush()).toEqual([saved.loopId])
  expect(saves).toHaveBeenCalledTimes(2)
  const { loop: applied } = await update(saved, 'replacement')
  expect(await f.store.flush()).toEqual([])
  expect(await read('saved')).toEqual([])
  expect(await read('replacement')).toEqual([applied])
  expect(await new ContinuousProgressLoopStore(join(f.root, 'loops.json')).load([saved.loopId])).toEqual([applied])
})
it('original progress lookup keeps the saved action when the startup index cannot fit on disk', async () => {
  const f = await fixture()
  const person = { principal: { kind: 'user' as const, id: 'human' } }
  const target = f.target, operationId = 'pause'
  const created = await f.manager.callProgress('agent.progress.create', { target, operationId: 'creation', intervalMs: 60_000, prompt: 'Original' }, person)
  if (!('loop' in created)) throw Error('Expected new progress')
  const { loop } = await f.manager.callProgress('agent.progress.action', { target, loopId: created.loop.loopId,
    expectedLoop: created.loop, action: 'pause', operationId }, person)
  await f.manager.stop()
  const path = join(f.root, 'loops.json')
  const old = new DatabaseSync(path)
  try { old.exec('DROP INDEX arrangement_mutation; VACUUM') } finally { old.close() }
  const unexpected = async () => { throw Error('Reopening cannot drive progress') }
  const reopen = (store = new ContinuousProgressLoopStore(path)) => {
    const manager = new ContinuousProgressLoopManager(store, unexpected, () => 100, unexpected)
    cleanup.push(() => manager.stop())
    return manager
  }
  const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
  const exec = DatabaseSync.prototype.exec
  const limited = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementationOnce(function (this: DatabaseSync, sql) {
    exec.call(this, 'PRAGMA max_page_count=1')
    exec.call(this, sql)
  })
  const reader = reopen()
  const read = (manager: ContinuousProgressLoopManager) => manager.callProgress('agent.progress.list', { target, operationId }, person)
  await expect(read(reader)).resolves.toEqual({ loops: [loop] })
  expect(limited.mock.results[0]).toMatchObject({ type: 'throw', value: { errcode: 13 } })
  expect(warning).toHaveBeenCalledWith(expect.stringContaining('index'), { code: 'AUTOMATION_UNCONFIRMED' })
  expect(reader.list()).toEqual([loop])
  await reader.stop()
  limited.mockRestore()
  const denied = new ContinuousProgressLoopStore(path)
  const writer = vi.spyOn(denied as unknown as { openExistingWriter(): DatabaseSync }, 'openExistingWriter')
  writer.mockImplementationOnce(() => { throw Object.assign(Error('Read-only mount'), { code: 'EACCES' }) })
  const readonly = reopen(denied)
  warning.mockClear()
  await expect(read(readonly)).resolves.toEqual({ loops: [loop] })
  expect(warning).toHaveBeenCalledWith(expect.stringContaining('index'), { code: 'AUTOMATION_UNCONFIRMED' })
  await readonly.stop()
  writer.mockImplementationOnce(() => {
    const wrong = new DatabaseSync(':memory:')
    wrong.exec("CREATE TABLE arrangement_owner(slot,id); INSERT INTO arrangement_owner VALUES (1,'wrong')")
    return wrong
  })
  await expect(read(reopen(denied))).rejects.toThrow('original identity')
  const next = reopen()
  expect(await read(next)).toEqual({ loops: [loop] })
  const db = new DatabaseSync(path, { readOnly: true })
  try { expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='arrangement_mutation'").get()).toBeDefined() }
  finally { db.close() }
  expect(f.sent).toEqual([])
})
it.each([1, 48])('original progress lookup reads only the saved creation after reopening with %i old loops', async count => {
  const f = await fixture()
  const person = { principal: { kind: 'user' as const, id: 'human' } }
  const request = { target: f.target, operationId: 'original-progress', prompt: 'Original instructions', intervalMs: 60_000 }
  const created = await f.manager.callProgress('agent.progress.create', request, person)
  if (!('loop' in created)) throw Error('Expected new progress')
  const { loop } = created
  const previous = Array.from({ length: count }, (_, index) => ({ ...f.target, loopId: 'older-' + index, status: 'stopped' as const, intervalMs: loop.intervalMs, nextCheckAt: loop.nextCheckAt,
    creationOperationId: 'other-' + index, prompt: 'Unrelated saved instructions. '.repeat(128) }))
  await f.store.save(previous)
  await f.manager.stop()
  const path = join(f.root, 'loops.json')
  const old = new DatabaseSync(path)
  try { old.exec('DROP INDEX IF EXISTS arrangement_mutation') } finally { old.close() }
  const store = new ContinuousProgressLoopStore(path)
  const unexpected = async () => { throw Error('A receipt lookup must not drive progress') }
  const manager = new ContinuousProgressLoopManager(store, unexpected, () => 100, unexpected)
  cleanup.push(() => manager.stop())
  await manager.start()
  const block = Promise.withResolvers<void>()
  const write = vi.spyOn(store as unknown as { commit(): Promise<void> }, 'commit')
    .mockImplementationOnce(async () => { await block.promise; throw Error('Backlog') })
  const backlog = store.save(previous)
  const reads = vi.spyOn(store, 'load'), writes = vi.spyOn(store, 'save')
  const copies = vi.spyOn(globalThis, 'structuredClone')
  const rows = vi.spyOn(StatementSync.prototype, 'get')
  const queries: string[] = []
  const all = StatementSync.prototype.all
  const readPlan = vi.spyOn(StatementSync.prototype, 'all').mockImplementation(function (this: StatementSync, ...args) {
    if (Object.is(args[0], request.operationId)) queries.push(this.sourceSQL)
    return all.apply(this, args)
  })
  const lookup = () => manager.callProgress('agent.progress.list', { target: f.target, operationId: request.operationId }, person)
  try { expect((await lookup()).loops).toEqual([loop]) }
  finally { block.resolve(); await expect(backlog).rejects.toThrow('Backlog'); write.mockRestore() }
  expect((await lookup()).loops).toEqual([loop])
  expect(reads.mock.calls.map(([ids]) => ids)).toEqual([[loop.loopId], [loop.loopId]])
  expect(rows.mock.results.flatMap(r => r.type === 'return' && r.value?.body ? [r.value.id] : [])).toEqual([loop.loopId, loop.loopId])
  expect(copies.mock.calls.some(([value]) => (value as ContinuousProgressLoop)?.loopId?.startsWith('older-'))).toBe(false)
  expect(writes).not.toHaveBeenCalled()
  readPlan.mockRestore()
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    expect(queries).toHaveLength(2)
    for (const query of queries) {
      const plan = db.prepare('EXPLAIN QUERY PLAN ' + query).all(request.operationId)
      expect(plan).toMatchObject([{ detail: expect.stringContaining('SEARCH arrangements USING INDEX') }])
    }
  } finally { db.close() }
  expect(await store.load([previous.at(-1)!.loopId])).toEqual([previous.at(-1)])
  await store.save(previous)
})
it.each([undefined,'earlier-cut'])('Goal preparation copies the original savedStart epoch (%s) rather than its later observation',async inputEpoch=>{
 const f=await fixture();await f.cut('later-goal-cut');await f.manager.stop()
 const goal={id:'original-goal',title:'Original goal',description:'Original work',status:'in_progress' as const,sessionIds:['recipient'],assigneeSessionIds:['recipient'],supervisorSessionId:'recipient',alignment:{revision:1,confirmedAt:1,summary:'Original work',openQuestions:[],criteria:[{id:'proof',text:'real result'}]}}
 const manager=new ContinuousProgressLoopManager(f.store,async()=>{throw Error('No initial dispatch')},()=>100,async(_loop,tickId)=>({session:f.client.agentSession('recipient'),observation:{process:'running',semantic:'idle',readiness:'ready',stale:false},now:100,tickId,inputByte:0,inputOccupied:false}) as never,undefined,{read:async()=>goal,inspectInitial:async()=> 'unconfirmed'})
 cleanup.push(()=>manager.stop())
 const request={...f.target,goalId:goal.id,alignmentRevision:1,intervalMs:60_000,operationId:'goal-birth',prompt:goal.description,...(inputEpoch===undefined?{}:{inputEpoch})}
 const prepared=await manager.prepareGoal(request)
 expect(prepared.inputEpoch).toBe(inputEpoch);expect(prepared.initialDelivery?.condition?.inputEpoch).toBe(inputEpoch)
 expect(prepared.initialDelivery?.condition?.expectedRun.runId).toBe('run-recipient')
 expect(await manager.prepareGoal(request)).toEqual(prepared)
 await expect(manager.prepareGoal({...request,inputEpoch:(await f.client.readAgentInputEpoch())!})).rejects.toMatchObject({code:'CONTROL_REQUEST_CONFLICT'})
 expect(f.inner.kernel.input).not.toHaveBeenCalled()
})
it.each([undefined,'original-birth-cut'])('Mote maintenance copies original creation birth (%s), and a later observation cannot renew its failed create',async inputEpoch=>{
 const f=await fixture(),currentEpoch=await f.cut('mote-later-cut')
 const {writeFile}=await import('node:fs/promises'),{AgentMuxSpatialStateStore}=await import('@agentmux/core')
 const {createHostMotePresence}=await import('../src/mote-presence.js'),{homeZoneId}=await import('../src/mote-model.js'),{SCRATCH_WORKSPACE_ID}=await import('../src/mote-topic-model.js')
 const configurationPath=join(f.root,'config.json');await writeFile(configurationPath,JSON.stringify({workspaces:[{id:SCRATCH_WORKSPACE_ID,hostId:'local',path:f.root}]}))
 const target={spaceId:'fixture-mote',zoneId:homeZoneId('fixture-mote'),expectedResource:{hostId:'local',workspaceId:SCRATCH_WORKSPACE_ID,workspacePath:f.root}}
 const spatial=new AgentMuxSpatialStateStore(join(f.root,'spatial.json'))
 await spatial.commit({expectedRevision:0,graph:{spaces:[{spaceId:target.spaceId,kind:'mote',name:'Fixture',hostId:'local',directoryPath:f.root,projectId:null,topicId:'fixture-mote'}],zones:[{zoneId:target.zoneId,workspaceId:SCRATCH_WORKSPACE_ID,kind:'home',hostId:'local',directoryPath:f.root,branch:null}],bindings:[{spaceId:target.spaceId,zoneId:target.zoneId}],tabs:[],regions:[],layouts:{},tabLayouts:{},resources:{}}})
 const resource={...target.expectedResource,zoneId:target.zoneId,zonePath:f.root,path:'MOTE.md'}
 const snapshot={target,identity:{hostId:'local',moteId:'fixture-mote'},status:'ready',resource,documentRevision:'original-file',roleRevision:'original-role',current:{hostId:'local',sessionId:'recipient',displayWorkspaceId:SCRATCH_WORKSPACE_ID,groupId:'g',tabId:'t',regionId:'r'},issue:null}
 const source=vi.spyOn(f.client,'inspectAgentCreation').mockResolvedValue({...f.client.agentSession('recipient'),creation:{inputEpoch}} as never)
 const files={read:async()=>({resource,result:{status:'read',document:{path:'MOTE.md',revision:'sha256:'+'0'.repeat(64),content:'---\nversion: 1\ndefaults:\n  presence:\n    enabled: true\n    intervalMs: 60000\n---\n'}}})}
 const calls=vi.spyOn(f.manager,'call')
 const presence=createHostMotePresence({configurationPath,spatial,files:files as never,main:{readCurrentMoteMain:async()=>structuredClone(snapshot),assertCurrent:async()=>{}} as never,schedules:f.manager,clients:f.coreClients});cleanup.push(async()=>presence.dispose())
 await f.manager.check(100);await f.manager.check(100)
 expect(source).toHaveBeenCalled();expect(f.manager.list()).toHaveLength(1)
 const original=f.manager.list()[0]!
 expect(original.inputEpoch).toBe(inputEpoch);expect(original.status).toBe('paused');expect(original.lastOutcome).toBe('unknown')
 source.mockResolvedValue({...f.client.agentSession('recipient'),creation:{inputEpoch:currentEpoch}} as never)
 f.now(10_000);presence.invalidate(target);await f.manager.check(10_000);await f.manager.check(10_000)
 const retained=f.manager.list()[0]!
 expect(retained.loopId).toBe(original.loopId);expect(retained.inputEpoch).toBe(inputEpoch);expect(retained.creationOperationId).toBe(original.creationOperationId)
 const attempts=calls.mock.calls.filter(([method])=>method==='schedule.create').map(([,p])=>(p as {inputEpoch?:string}).inputEpoch)
 expect(attempts.length).toBeGreaterThanOrEqual(2);expect(attempts.every(value=>value===inputEpoch)).toBe(true)
 expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

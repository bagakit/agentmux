import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { parseAgentMuxControlRequest, parseAgentMuxControlReceipt } from '../../../packages/core/src/control-codec'
import type { AgentInputSubmissionReceipt } from '../../../packages/core/src/agent-input-wait'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc'
import { useAppStore, agentSteerCanEdit, type AgentSteerQueueEntry } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import type { SessionSnapshot } from '../src/shared/contracts'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'

const initial = useAppStore.getState()
const agent: Extract<SessionSnapshot, {kind:'agent'}> = {
 id:'pending-edit-session', promptSubmissionPredecessor:null, kind:'agent', providerId:'codex', executorId:'codex',hostId:'local',
 workspacePath:_hygiene_fixturePath("private-fixture"),label:'Pending edit',createdAt:1,updatedAt:1,agentSessionUpdatedAt:1,
 processState:'running',status:{state:'working',source:'native-hook',observedAt:1},latestOutputBytes:0,
 capabilities:{terminal:true,timeline:'complete-events',permission:'respond',providerResume:true,replyCorrelation:'none'},
 control:{kind:'agent',hostId:'local',agentSessionId:'pending-edit-session',run:{runId:'pending-edit-run'}}
}
function seed(): AgentSteerQueueEntry[] {
 useAppStore.setState({ sessions:[agent], agentSteerQueues:{}, agentSteerInFlight:{}, agentSteerInFlightPhase:{}, agentComposerDrafts:{[agent.id]:'keep bottom draft'} })
 for (const text of ['first unselected','second original','third unselected']) expect(useAppStore.getState().enqueueAgentSteer(agent.id,text,undefined,undefined,'manual','keep original note')).toBe(true)
 return useAppStore.getState().agentSteerQueues[agent.id]!
}
function terminalReceipt(prompt: string, submissionId: string): AgentInputSubmissionReceipt {
 const key = { kind: 'prompt' as const, agentSessionId: agent.id, expectedRun: agent.control.run, submissionId }
 const ref = { key, waitGeneration: 1 }, gateId = 'original-terminal-gate'
 const data = prompt + '\r'
 return {
  key, ref, persistence: 'confirmed', status: 'terminal-confirmed', observation: 'closed',
  control: { ref, state: 'dispatch-authorized', gateId, at: 1 },
  admission: { agentSessionId: agent.id, run: key.expectedRun, admission: {
   inputKey: key, inputDispatch: { ref, gateId }, submissionId, operationId: 'original-terminal-write',
   transport: 'pty', startByte: 0, endByte: Buffer.byteLength(data), acknowledged: true,
   intent: { run: key.expectedRun, ownerInstanceId: 'original-terminal-owner', prompt, execution: 'immediate',
    admissionIntent: { kind: 'manual-actor', expectedRun: key.expectedRun }, plan: { kind: 'single-phase', data },
    message: { userContent: prompt, authorHuman: true } }
  } }
 }
}
beforeEach(async () => {
 const close=await useAppStore.getState().initialize();close();useAppStore.setState(initial,true)
 vi.spyOn(api.sessions,'refresh').mockResolvedValue(agent)
})
afterEach(() => {useAppStore.setState(initial,true);vi.restoreAllMocks()})

describe('pending text is edited by its original queue owner',()=>{
 it('returns only original Run occupation from the Desktop draft and pending owner', async () => {
  const before = seed()
  const service = new AgentMuxRpcService({ execute: request => useAppStore.getState().executeControl(request) })
  const principal = { principal: { kind: 'user' as const, id: 'private-owner' } }
  const runId = agent.control.run.runId
  const inspect = (closeoutRunId = runId) => service.call('message.pending.ls', { agentSessionId: agent.id, closeoutRunId }, principal)
  const view = createWorkbenchTab('original-view', { kind: 'agent', phase: 'attached', sessionId: agent.id, workspaceId: 'original-project', regionId: 'original-region' })
  try {
   await expect(inspect()).resolves.toEqual({ agentSessionId: agent.id, messages: [], occupation: { runId, state: 'draft' } })
   useAppStore.setState({ tabs: { [view.id]: view }, agentComposerDrafts: { 'original-region': 'region draft' } })
   await expect(inspect()).resolves.toMatchObject({ messages: [], occupation: { runId, state: 'draft' } })
   useAppStore.setState({ agentComposerDrafts: {} })
   await expect(inspect()).resolves.toMatchObject({ occupation: { runId, state: 'pending' } })
   expect(useAppStore.getState().agentSteerQueues[agent.id]).toEqual(before)
   useAppStore.setState({ tabs: {}, agentSteerQueues: {}, agentComposerDrafts: { unrelated: 'leave this draft' } })
   await expect(inspect()).resolves.toMatchObject({ occupation: { runId, state: 'clear' } })
   await expect(inspect('another-run')).resolves.toMatchObject({ occupation: { runId: 'another-run', state: 'unknown' } })
  } finally { await service.dispose() }
 })
 it('orders Desktop closeout with draft and queue writes and reconciles the original retired Run', async () => {
  const runId = agent.control.run.runId, operationId = 'same-original-stop'
  const view = createWorkbenchTab('original-view', { kind: 'agent', phase: 'attached', sessionId: agent.id, workspaceId: 'original-project', regionId: 'original-region' })
  useAppStore.setState({ sessions: [agent], tabs: { [view.id]: view } })
  const service = new AgentMuxRpcService({ execute: (request, _name, context) => useAppStore.getState().executeControl(request, context?.signal) })
  const principal = { transport: 'unix' as const, principal: { kind: 'user' as const, id: 'private-owner' } }
  const request = { agentSessionId: agent.id, closeoutRunId: runId, closeout: { action: 'admit' as const, operationId } }
  const ownOperation = () => Object.values(useAppStore.getState().agentOperations).find(operation => operation.operationId === operationId)
  try {
   await expect(service.call('message.pending.ls', request, { ...principal, transport: 'local' } as never)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
   const afterObservation = useAppStore.subscribe(() => {
    if (ownOperation()?.phase === 'unconfirmed' && !useAppStore.getState().agentComposerDrafts['original-region'])
     useAppStore.getState().setAgentComposerDraft('original-region', 'typed during the original checkpoint')
   })
   try {
    await expect(service.call('message.pending.ls', request, principal)).resolves.toMatchObject({ occupation: { runId, state: 'draft', operationId } })
   } finally { afterObservation() }
   expect(useAppStore.getState().agentComposerDrafts['original-region']).toBe('typed during the original checkpoint')
   useAppStore.getState().setAgentComposerDraft('original-region', '')
   expect(useAppStore.getState().enqueueAgentSteer('original-region', 'region-owned input', undefined, undefined,
    'manual', undefined, { originalSession: agent })).toBe(true)
   await expect(service.call('message.pending.ls', request, principal)).resolves.toMatchObject({ occupation: { runId, state: 'pending', operationId } })
   useAppStore.setState({ agentSteerQueues: {} })
   await expect(service.call('message.pending.ls', request, principal)).resolves.toMatchObject({ occupation: { runId, state: 'clear', operationId } })
   expect(ownOperation()).toMatchObject({ kind: 'stop', control: agent.control, phase: 'pending', inputCloseout: true })
   useAppStore.getState().setAgentComposerDraft('original-region', 'late, still editable')
   const provider = vi.spyOn(api.sessions, 'submitPrompt')
   expect(useAppStore.getState().send(agent.id, 'late submitted text', undefined, 'manual')).toBe(true)
   expect(provider).not.toHaveBeenCalled()
   expect(useAppStore.getState().agentSteerQueues[agent.id]?.[0]).toMatchObject({ text: 'late submitted text', runId, awaitingExplicitSend: true })
   useAppStore.setState({ sessions: [], tabs: {} })
   vi.spyOn(api.sessions, 'inspectStop').mockResolvedValue({ phase: 'retired', agentSessionId: agent.id, expectedRun: { runId },
    operationIdMatched: true, observedAt: Date.now(), retiredAt: Date.now(), canRetry: false })
   await service.call('message.pending.ls', { ...request, closeout: { action: 'reconcile', operationId } }, principal)
   expect(ownOperation()?.phase).toBe('succeeded')
   expect(useAppStore.getState().agentComposerDrafts['original-region']).toBe('late, still editable')
   expect(useAppStore.getState().agentSteerQueues[agent.id]?.[0]?.text).toBe('late submitted text')
  } finally { await service.dispose() }
 })
 it('preserves detached edits through cancelled Desktop closeout and unavailable original Stop readback', async () => {
  const runId = agent.control.run.runId, operationId = 'cancelled-original-stop', abort = new AbortController()
  useAppStore.setState({ sessions: [agent], tabs: {} })
  const service = new AgentMuxRpcService({ execute: (request, _name, context) => useAppStore.getState().executeControl(request, context?.signal) })
  const principal = { transport: 'unix' as const, principal: { kind: 'user' as const, id: 'private-owner' } }
  const request = { agentSessionId: agent.id, closeoutRunId: runId, closeout: { action: 'admit' as const, operationId } }
  const ownOperation = () => Object.values(useAppStore.getState().agentOperations).find(operation => operation.operationId === operationId)
  const checkpointReader = useAppStore.subscribe(() => { if (ownOperation()) abort.abort(new Error('original reader cancelled')) })
  try {
   try { await expect(service.call('message.pending.ls', request, { ...principal, signal: abort.signal })).rejects.toThrow('original reader cancelled') }
   finally { checkpointReader() }
   expect(ownOperation()).toMatchObject({ phase: 'unconfirmed', control: agent.control })
   const inspect = vi.spyOn(api.sessions, 'inspectStop').mockRejectedValueOnce(new Error('original Host disconnected'))
    .mockResolvedValueOnce({ phase: 'not-requested', agentSessionId: agent.id, expectedRun: { runId }, operationIdMatched: false,
     canRetry: true, observedAt: Date.now() })
   const reconcile = { ...request, closeout: { action: 'reconcile' as const, operationId } }
   useAppStore.getState().setAgentComposerDraft(agent.id, 'detached draft after cancellation')
   await service.call('message.pending.ls', reconcile, principal)
   expect(ownOperation()?.phase).toBe('unconfirmed')
   await service.call('message.pending.ls', reconcile, principal)
   expect(inspect.mock.calls).toEqual([[agent.control, operationId], [agent.control, operationId]])
   expect(ownOperation()?.phase).toBe('failed')
   expect(useAppStore.getState().agentComposerDrafts[agent.id]).toBe('detached draft after cancellation')
  } finally { await service.dispose() }
 })
 it('changes one body, preserving identity, target, order, facts and draft; saving never submits',async()=>{
  const before=seed();const target=before[1]!
  const submit=vi.spyOn(api.sessions,'submitPrompt').mockImplementation(async (_route, prompt, id) => terminalReceipt(prompt, id))
  const next='edited second\nwith full contents'
  useAppStore.getState().editQueuedAgentSteer(agent.id,target.operationId,target.text,next)
  const queue=useAppStore.getState().agentSteerQueues[agent.id]!
  expect(queue).toEqual([before[0],{...target,text:next},before[2]])
  await new Promise(resolve=>setImmediate(resolve))
  expect(submit).not.toHaveBeenCalled();expect(useAppStore.getState().agentComposerDrafts[agent.id]).toBe('keep bottom draft')
  await expect(useAppStore.getState().sendQueuedAgentSteer(agent.id,target.operationId)).resolves.toBe('submitted')
  expect(submit).toHaveBeenCalledTimes(1);expect(submit.mock.calls[0]!.slice(1,3)).toEqual([next,target.operationId])
  const sent=useAppStore.getState().agentSteerQueues[agent.id]!
  expect(sent[1]).toMatchObject({operationId:target.operationId,runId:target.runId,text:next,archived:true,
   inputReceipt:terminalReceipt(next,target.operationId)})
  expect([sent[0],sent[2]]).toEqual([before[0],before[2]])
 })
 it('refuses stale text, unknown receipts and in-flight preparation without changing any message',()=>{
  const before=seed();const target=before[1]!
  expect(()=>useAppStore.getState().editQueuedAgentSteer(agent.id,target.operationId,'stale','new')).toThrow('changed while')
  for(const condition of [undefined,{expectedRun:agent.control.run,afterSubmissionId:null}]){
   const {promptCondition:_removed,...without}=target
   const entry=condition===undefined?without:{...target,promptCondition:condition}
   useAppStore.setState({agentSteerQueues:{[agent.id]:[before[0]!,entry,before[2]!]}})
   expect(agentSteerCanEdit(entry)).toBe(false)
   expect(()=>useAppStore.getState().editQueuedAgentSteer(agent.id,target.operationId,target.text,'new')).toThrow('original delivery is unknown')
   expect(useAppStore.getState().agentSteerQueues[agent.id]![1]).toEqual(entry)
  }
  useAppStore.setState({agentSteerQueues:{[agent.id]:before},agentSteerInFlight:{[agent.id]:target.operationId},agentSteerInFlightPhase:{[agent.id]:'preparing'}})
  expect(()=>useAppStore.getState().editQueuedAgentSteer(agent.id,target.operationId,target.text,'new')).toThrow('preparing')
  expect(useAppStore.getState().agentSteerQueues[agent.id]).toEqual(before)
 })
 it('keeps the original retired Run binding editable before admission, and rejects bad bodies or wrong identities',()=>{
  const before=seed();const target={...before[1]!,runId:'old-original-run'}
  useAppStore.setState({agentSteerQueues:{[agent.id]:[target]}})
  useAppStore.getState().editQueuedAgentSteer(agent.id,target.operationId,target.text,'changed for original target')
  expect(useAppStore.getState().agentSteerQueues[agent.id]![0]).toEqual({...target,text:'changed for original target'})
  for(const text of ['  ','null\0body']) expect(()=>useAppStore.getState().editQueuedAgentSteer(agent.id,target.operationId,'changed for original target',text)).toThrow('empty or contains a null character')
  const completeText='x'.repeat(17*1024*1024)
  useAppStore.getState().editQueuedAgentSteer(agent.id,target.operationId,'changed for original target',completeText)
  expect(useAppStore.getState().agentSteerQueues[agent.id]![0]).toEqual({...target,text:completeText})
  expect(()=>useAppStore.getState().editQueuedAgentSteer('other-session',target.operationId,completeText,'new')).toThrow('no longer available')
 })
 it('cannot change the message while its original Core input is pending',async()=>{
  const target=seed()[1]!
  const reply=Promise.withResolvers<AgentInputSubmissionReceipt>()
  const submit=vi.spyOn(api.sessions,'submitPrompt').mockReturnValue(reply.promise)
  const attempt=useAppStore.getState().sendQueuedAgentSteer(agent.id,target.operationId)
  try {
   await vi.waitFor(()=>expect(submit).toHaveBeenCalledOnce())
   expect(submit.mock.calls[0]!.slice(0,4)).toEqual([agent.control,target.text,target.operationId,
    {expectedRun:agent.control.run,admissionIntent:{kind:'manual-actor'}}])
   expect(()=>useAppStore.getState().editQueuedAgentSteer(agent.id,target.operationId,target.text,'race')).toThrow('preparing')
   expect(useAppStore.getState().agentSteerQueues[agent.id]![1]).toMatchObject({operationId:target.operationId,text:target.text})
  } finally {
   reply.resolve(terminalReceipt(target.text,target.operationId))
   await expect(attempt).resolves.toBe('submitted')
  }
 })
 it('strict public parameters and result identities cannot smuggle target, author or editable receipts',()=>{
  const base={schemaVersion:5,requestId:'edit-request',operation:'message.pending.edit',agentSessionId:agent.id,pendingId:'pending',expectedText:'before',text:'after'}
  expect(parseAgentMuxControlRequest(base)).toEqual(base)
  for(const extra of [{authorHuman:true},{runId:'another-run'},{caller:{agentSessionId:'forged'}}]) expect(()=>parseAgentMuxControlRequest({...base,...extra})).toThrow()
  const message={pendingId:'x',text:'x',runId:agent.control.run.runId,enqueuedAt:1,status:'queued',phase:'submitting',
   editable:false,delivery:'unconfirmed',errorCode:null,error:null,archived:false}
  const receipt={schemaVersion:5,requestId:'r',ok:true,operation:'message.pending.ls',
   result:{agentSessionId:agent.id,messages:[message]}}
  expect(parseAgentMuxControlReceipt(receipt)).toEqual(receipt)
  expect(()=>parseAgentMuxControlReceipt({...receipt,result:{agentSessionId:agent.id,messages:[{...message,editable:true}]}})).toThrow('Pending message facts are invalid')
 })
 it('requires transport-approved human mutation and refuses absent or Agent principals',async()=>{
  const before=seed(), target=before[1]!
  const service=new AgentMuxRpcService({execute:request=>useAppStore.getState().executeControl(request)})
  const params={agentSessionId:agent.id,pendingId:target.operationId,expectedText:target.text,text:'revised by user'}
  for(const context of [{},{principal:{kind:'agent',id:'claim'}},{principal:{kind:'user',id:''}},
   {principal:{kind:'user',id:'  '}},{principal:{kind:'device',id:'bad\0id'}},{principal:{kind:'device',id:1}},
   {principal:{kind:'user',id:'user'},caller:{agentSessionId:'claim',capability:'claim'}},
   {principal:{kind:'device',id:'device'},caller:{} }]) {
   await expect(service.call('message.pending.edit',params,context as any)).rejects.toMatchObject({code:'AGENT_CAPABILITY_INVALID'})
   expect(useAppStore.getState().agentSteerQueues[agent.id]).toEqual(before)
  }
  const result=await service.call('message.pending.edit',params,{principal:{kind:'device',id:'trusted-device'}})
  expect(result.message.text).toBe(params.text)
  await service.dispose()
 })
 it('does not claim submission when a failed original input is archived as dispatch ends',async()=>{
  const before=seed(), target=before[1]!
  const submit=vi.spyOn(api.sessions,'submitPrompt').mockResolvedValue(undefined)
  const inspect=vi.spyOn(api.sessions,'inspectInput').mockResolvedValue(null)
  const control=useAppStore.getState().executeControl
  const archive=Promise.withResolvers<Awaited<ReturnType<typeof control>>>()
  const dispose=useAppStore.subscribe((state,previous)=>{
   if(previous.agentSteerInFlight[agent.id]===target.operationId && !state.agentSteerInFlight[agent.id]) {
    archive.resolve(control({schemaVersion:5,requestId:'archive-race',operation:'message.pending.archive',
     agentSessionId:agent.id,pendingId:target.operationId,expectedText:target.text}))
   }
  })
  try {
   await expect(control({schemaVersion:5,requestId:'send-race',operation:'message.pending.send',agentSessionId:agent.id,pendingId:target.operationId}))
    .rejects.toMatchObject({code:'AGENT_PROMPT_INPUT_UNCONFIRMED',logId:expect.any(String)})
   await expect(archive.promise).resolves.toMatchObject({changed:true,message:{pendingId:target.operationId,text:target.text,
    runId:target.runId,delivery:'unconfirmed',archived:true,editable:false}})
   expect(inspect).toHaveBeenCalledExactlyOnceWith(agent.control,{kind:'prompt',agentSessionId:agent.id,
    expectedRun:agent.control.run,submissionId:target.operationId})
   expect(submit).toHaveBeenCalledOnce()
   const after=useAppStore.getState().agentSteerQueues[agent.id]!
   expect([after[0],after[2]]).toEqual([before[0],before[2]])
   expect(after[1]).toMatchObject({operationId:target.operationId,text:target.text,archived:true,inputIntakeStarted:true})
  } finally {dispose()}
 })
 it('actual compiled CLI and typed RPC list/edit/send the same live Store, including a non-first message',async()=>{
  const before=seed(),target=before[1]!;const root=await mkdtemp(join(tmpdir(),'am-pending-'))
  const server=new AgentMuxControlServer({socketPath:join(root,'control.sock'),execute:request=>useAppStore.getState().executeControl(request)})
  const submit=vi.spyOn(api.sessions,'submitPrompt').mockImplementation(async (_route, prompt, id) => terminalReceipt(prompt, id))
  await server.start()
  const client=await connectAgentMuxRpc({endpoint:{transport:'unix',path:server.path}})
  const run=async(args:string[])=>{
   const result=await runCompiledObjectCli(['--endpoint',`unix://${server.path}`,'message','pending',...args],objectCliEnvironment(root))
   expect(result.stderr).toBe('');expect(result.code).toBe(0);return JSON.parse(result.stdout).result
  }
  try{
   const listed=await run(['ls','--session',agent.id]);expect(listed.messages.map((item:{pendingId:string})=>item.pendingId)).toEqual(before.map(item=>item.operationId))
   const text='CLI revised second\nfull contents'
   const edited=await run(['edit','--session',agent.id,'--pending-id',target.operationId,'--expected-text',target.text,'--text',text])
   expect(edited.changed).toBe(true);expect(edited.message.text).toBe(text);expect(submit).not.toHaveBeenCalled()
   const observed=await client.call('message.pending.ls',{agentSessionId:agent.id})
   expect(observed.messages[1]!.text).toBe(text);expect(observed.messages[1]!.runId).toBe(target.runId)
   const sent=await run(['send','--session',agent.id,'--pending-id',target.operationId])
   expect(sent).toMatchObject({pendingId:target.operationId,disposition:'submitted',
    message:{pendingId:target.operationId,runId:target.runId,text,archived:true,delivery:'confirmed',editable:false}})
   expect(submit).toHaveBeenCalledTimes(1);expect(submit.mock.calls[0]!.slice(1,3)).toEqual([text,target.operationId])
   const settled=await client.call('message.pending.ls',{agentSessionId:agent.id})
   expect(settled.messages.filter(item=>!item.archived).map(item=>item.pendingId)).toEqual([before[0]!.operationId,before[2]!.operationId])
   expect(settled.messages.find(item=>item.pendingId===target.operationId)).toEqual(sent.message)
  }finally{await client.dispose();await server.stop();await rm(root,{recursive:true})}
 },20000)
})

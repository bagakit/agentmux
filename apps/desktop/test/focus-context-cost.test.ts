import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import {expect,it,vi} from 'vitest'
import {msUntilSemanticStatusStale} from '@agentmux/core/agent-status'
import {replaceSessionPresentationAt} from '../src/renderer/src/lib/session-presentation'
import {reduceTimelineSnapshot} from '../src/renderer/src/lib/session-state'
import {patchSessionTimelines} from '../src/renderer/src/lib/session-timeline-patch'
import {api} from '../src/renderer/src/lib/api'
import {createFocusNavigationSummarySelector, createFocusProjectionSelector} from '../src/renderer/src/lib/focus-context'
import type {AgentTimelineSnapshot} from '@agentmux/core'

for (const count of [16, 1024]) it(`updates the last Agent without revisiting ${count} interrupted identities`, async ({ task }) => {
  const { sessions } = await api.sessions.snapshot()
  const base = sessions.find(session => session.kind === 'agent')!
  let reads = 0
  const stopped = Array.from({ length: count }, (_, i) => new Proxy({
    ...base, id: `stopped-${i}`, processState: 'interrupted' as const,
    control: { ...base.control, agentSessionId: `stopped-${i}` }
  }, { get(target, key, receiver) { reads++; return Reflect.get(target, key, receiver) } }))
  const active = { ...base, processState: 'running' as const, status: { state: 'working' as const, source: 'native-hook' as const, observedAt: Date.now() } }
  const input = { sessions: [...stopped, active], config: await api.config.get(), agentNames: {}, timelines: {}, scratchTopicSnapshots: {} }
  const select = createFocusProjectionSelector()
  const navigation = createFocusNavigationSummarySelector()
  const before = select(input, true, 'metadata')
  const counts = navigation(input)
  expect(before.contexts).toHaveLength(count + 1)
  expect(reads).toBeGreaterThan(count)
  const failed = { ...active, status: { ...active.status, state: 'error' as const, detail: 'Original failure' } }
  const changed = replaceSessionPresentationAt(input.sessions, count, failed)
  reads = 0
  const next = select({ ...input, sessions: changed }, true, 'metadata')
  const updated = navigation({ ...input, sessions: changed })
  expect(updated).toEqual({ ...counts, working: counts.working - 1, errors: counts.errors + 1 })
  expect(reads).toBe(0)
  expect(next.contexts[count]).toMatchObject({ id: active.id, bucket: 'attention' })
  expect(next.laneContexts[count]!.bucket).toBe('attention')
  expect(before.contexts[count]!.bucket).toBe('working')
  expect(next.contexts[0]).toBe(before.contexts[0])
  const repeated = replaceSessionPresentationAt(changed, count, { ...failed })
  expect(select({ ...input, sessions: repeated }, true, 'metadata')).toBe(next)
  expect(navigation({ ...input, sessions: repeated })).toEqual(updated)
  expect(reads).toBe(0)
  const agentSessionId = active.control.agentSessionId
  const reply = (content: string, revision: number): AgentTimelineSnapshot => ({
    agentSessionId, revision, items: [{ id: 'reply', agentSessionId, kind: 'assistant_message',
      source: 'native-hook', status: 'complete', title: 'Reply', content, createdAt: active.updatedAt, updatedAt: active.updatedAt }]
  })
  const { timelines: first } = reduceTimelineSnapshot({
    sessions: repeated, timelines: input.timelines, pendingAgentLaunches: {}, tabs: {}, layouts: {}, viewModes: {}
  }, reply('First answer', 1), active.id)
  reads = 0
  const received = select({ ...input, sessions: repeated, timelines: first }, true, 'metadata')
  expect(received.contexts[count]!.recap?.reading?.text).toBe('First answer')
  expect(reads).toBe(0)
  const second = patchSessionTimelines(first, { [active.id]: reply('New answer', 2) })
  const resumed = replaceSessionPresentationAt(repeated, count, active)
  const combined = select({ ...input, sessions: resumed, timelines: second }, true, 'metadata')
  expect(combined.contexts[count]!.recap?.reading?.text).toBe('New answer')
  expect(combined.contexts[count]!.bucket).toBe('working')
  expect(combined.contexts[0]).toBe(before.contexts[0])
  expect(reads).toBe(0)
  const deleted = patchSessionTimelines(second, { [active.id]: null })
  expect(select({ ...input, sessions: resumed, timelines: deleted }, true, 'metadata').contexts[count]!.recap).toBeNull()
  expect(reads).toBe(0)
  Object.assign(task.meta, { benchmark: { [`stopped-${count}`]: { interrupted: count, peerReads: reads } } })
})

it('reads both subjects when Timeline patches skip a version or accompany a different Session', async () => {
  const { sessions } = await api.sessions.snapshot()
  const base = sessions.find(session => session.kind === 'agent')!
  const peer = { ...base, id: 'peer', control: { ...base.control, agentSessionId: 'peer' } }
  const input = { sessions: [base, peer], timelines: {}, config: await api.config.get(), agentNames: {}, scratchTopicSnapshots: {} }
  const select = createFocusProjectionSelector()
  select(input)
  const reply = (agentSessionId: string): AgentTimelineSnapshot => ({ agentSessionId, revision: 1,
    items: [{ id: 'answer', agentSessionId, kind: 'assistant_message', title: 'Answer', content: agentSessionId,
      source: 'native-hook', status: 'complete', createdAt: base.updatedAt, updatedAt: base.updatedAt }] })
  const skipped = patchSessionTimelines(input.timelines, { [base.id]: reply(base.control.agentSessionId) })
  const both = patchSessionTimelines(skipped, { [peer.id]: reply(peer.id) })
  expect(select({ ...input, timelines: both }).contexts.map(row => row.recap?.reading?.text))
    .toEqual([base.control.agentSessionId, peer.id])
  const changed = replaceSessionPresentationAt(input.sessions, 1, { ...peer, label: 'New peer name' })
  const cleared = patchSessionTimelines(both, { [base.id]: null })
  const result = select({ ...input, sessions: changed, timelines: cleared })
  expect(result.contexts[0]!.recap).toBeNull()
  expect(result.contexts[1]!.name).toBe('New peer name')
})

it('refreshes expired peers and rereads a skipped status version', async () => {
  const { sessions } = await api.sessions.snapshot()
  const base = sessions.find(session => session.kind === 'agent')!
  const now = Date.now()
  const status = { state: 'working' as const, source: 'native-hook' as const, observedAt: now }
  const peer = { ...base, status, processState: 'running' as const }
  const target = { ...peer, id: 'target', control: { ...peer.control, agentSessionId: 'target' } }
  const input = { sessions: [peer, target], config: await api.config.get(), timelines: {}, agentNames: {}, scratchTopicSnapshots: {} }
  const select = createFocusProjectionSelector()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  try {
    expect(select(input).contexts[0]!.activitySemantic).toBe('active')
    clock.mockReturnValue(now + msUntilSemanticStatusStale(status, now))
    const refreshed = replaceSessionPresentationAt(input.sessions, 1, { ...target, status: { ...status, observedAt: Date.now() } })
    expect(select({ ...input, sessions: refreshed }).contexts.map(row => row.activitySemantic)).toEqual(['unknown', 'active'])
    const first = replaceSessionPresentationAt(refreshed, 0, { ...peer, status: { ...status, state: 'error' } })
    const second = replaceSessionPresentationAt(first, 1, { ...target, status: { ...status, state: 'done' } })
    expect(select({ ...input, sessions: second }).contexts.map(row => row.bucket)).toEqual(['attention', 'idle'])
  } finally { clock.mockRestore() }
})

it('skips unrelated Store writes and derives only one changed context at both input sizes',async()=>{
  const baseConfig=await api.config.get(), {sessions:available}=await api.sessions.snapshot(), base=available.find(session=>session.kind==='agent')!
  for(const [sessionCount,projectCount] of [[14,54],[112,432]]) {
    let pathReads=0,idReads=0
    const timelineReads:Record<string,number>={}
    const workspaces=Array.from({length:projectCount!},(_,i)=>new Proxy({id:`project-${i}`,name:`Project ${i}`,hostId:'local',path:_hygiene_fixturePath(`focus-cost-${i}`),kind:'folder' as const},{get(target,key,receiver){if(key==='path')pathReads++;return Reflect.get(target,key,receiver)}}))
    const sessions=Array.from({length:sessionCount!},(_,i)=>new Proxy({...base,control:{...base.control,agentSessionId:`session-${i}`},id:`session-${i}`,hostId:'local',workspacePath:_hygiene_fixturePath("focus-cost-0"),status:{...base.status,state:'working' as const}},{get(target,key,receiver){if(key==='id')idReads++;return Reflect.get(target,key,receiver)}}))
    const timelines:Record<string,AgentTimelineSnapshot>={}
    for(let i=0;i<sessionCount!;i++)timelines[`session-${i}`]=new Proxy({agentSessionId:`session-${i}`,revision:1,items:[]},{get(target,key,receiver){if(key==='items')timelineReads[`session-${i}`]=(timelineReads[`session-${i}`]??0)+1;return Reflect.get(target,key,receiver)}})
    const lookups: PropertyKey[] = []
    const observed = new Proxy(timelines, {get(target,key,receiver) {
      lookups.push(key)
      return Reflect.get(target,key,receiver)
    }})
    const input={sessions,config:{...baseConfig,workspaces},timelines:observed,agentNames:{},scratchTopicSnapshots:{}}
    const select=createFocusProjectionSelector(), before=select(input)
    expect(before.contexts).toHaveLength(sessionCount!)
    pathReads=0;idReads=0;for(const id of Object.keys(timelineReads))delete timelineReads[id]
    expect(select({...input})).toBe(before)
    expect({pathReads,idReads,timelineReads}).toEqual({pathReads:0,idReads:0,timelineReads:{}})
    lookups.length=0
    const renamed=select({...input,agentNames:{'session-0':'Changed only this task'}})
    expect(renamed.contexts[0]!.name).toBe('Changed only this task')
    expect(renamed.laneContexts).toBe(before.laneContexts)
    expect(renamed.contexts.slice(1)).toEqual(before.contexts.slice(1))
    expect(pathReads).toBe(0) // A new name does not change the original scope.
    expect(lookups).toEqual([])
    expect(Object.keys(timelineReads)).toEqual(['session-0'])
    expect(timelineReads['session-0']).toBeLessThanOrEqual(3)
    for (let i=1;i<sessionCount!;i++) expect(renamed.contexts[i]).toBe(before.contexts[i])
    pathReads=0;for(const id of Object.keys(timelineReads))delete timelineReads[id]
    const changed=select({...input,agentNames:{'session-0':'Changed only this task'},sessions:sessions.map((session,index)=>index===0?{...session,status:{...session.status,state:'done' as const}}:session)})
    expect(changed.contexts[0]!.bucket).toBe('idle')
    expect(changed.laneContexts).not.toBe(renamed.laneContexts)
    expect(changed.laneContexts.slice(1)).toEqual(renamed.laneContexts.slice(1))
    expect(pathReads).toBe(0);expect(Object.keys(timelineReads)).toEqual(['session-0'])
    expect(timelineReads['session-0']).toBeLessThanOrEqual(3)
  }
})

it('keeps PMO requests separate in the same cache and invalidates actual owner changes',async()=>{
  const config=await api.config.get(),{sessions}=await api.sessions.snapshot(),base=sessions.find(session=>session.kind==='agent')!
  const workspace={id:'__scratch__',hostId:'local',name:'Topics',path:_hygiene_fixturePath("focus-topics"),kind:'folder' as const}
  const pmo={...base,id:'pmo',hostId:'local',workspacePath:_hygiene_fixturePath("focus-topics/topic--launcher--leader"),status:{...base.status,state:'waiting' as const}}
  const execution={...base,id:'execution',hostId:'local',workspacePath:_hygiene_fixturePath("focus-topics/topic--launcher--task"),status:{...base.status,state:'working' as const}}
  const scratchTopicSnapshots={ [workspace.id]: {scope:JSON.stringify([workspace.hostId,workspace.path]),revision:1,reading:false,error:null,topics:[
    {id:'launcher:leader',kind:'mote' as const,title:'Leader',summary:'',directoryPath:pmo.workspacePath,identityDirectoryPath:pmo.workspacePath,topicPath:pmo.workspacePath+'/topic.md',collaborators:[]},
    {id:'launcher:task',kind:'topic' as const,title:'Task',summary:'',directoryPath:execution.workspacePath,identityDirectoryPath:execution.workspacePath,topicPath:execution.workspacePath+'/topic.md',collaborators:[]}
  ] } }
  const select=createFocusProjectionSelector(),input={sessions:[pmo,execution],config:{...config,workspaces:[workspace]},timelines:{},agentNames:{},scratchTopicSnapshots}
  const before=select(input)
  expect(before.contexts.map(row=>row.id)).toEqual(['execution'])
  expect(before.coordinationContexts).toEqual([])
  const settled=select({...input,sessions:replaceSessionPresentationAt(input.sessions,0,{...pmo,status:{...pmo.status,state:'done'}})})
  expect(settled.contexts).toBe(before.contexts);expect(settled).toBe(before)
  const moved=select({...input,sessions:[{...pmo,workspacePath:execution.workspacePath},execution]})
  expect(moved.contexts.map(row=>row.id)).toEqual(['pmo','execution']);expect(moved.coordinationContexts).toEqual([])
  const renamed=select({...input,config:{...input.config,workspaces:[{...workspace,name:'Renamed Topics'}]}})
  expect(renamed.contexts).toHaveLength(1);expect(renamed.contexts[0]!.workspaceName).toBe('Renamed Topics')
})

it('keeps duplicate display occurrences distinct when one shared snapshot changes', async () => {
  const { sessions } = await api.sessions.snapshot()
  const base = sessions.find(session => session.kind === 'agent')!
  const input = { sessions: [base, base], config: await api.config.get(), timelines: {}, agentNames: {}, scratchTopicSnapshots: {} }
  const select = createFocusProjectionSelector()
  const before = select(input)
  const updated = replaceSessionPresentationAt(input.sessions, 0, { ...base, label: 'First occurrence only' })
  const after = select({ ...input, sessions: updated })
  expect(after.contexts.map(row => row.name)).toEqual(['First occurrence only', before.contexts[1]!.name])
})

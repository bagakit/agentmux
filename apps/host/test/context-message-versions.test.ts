import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { AgentMuxControlServer, connectAgentMuxRpc, type ContextSignal, type UserContextChannel } from '@agentmux/core'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { ContextStore } from '../src/context/store.js'
import { fixture, person, source } from './helpers/context-heartbeat.js'

const configure = { source, enabled: true, retention: 'full' } as const
const message = { id:'original', senderId:'sender', at:1, kind:'text', text:'first' } as const
const denied = { code:'CONTROL_PERMISSION_DENIED' }
async function save(sample:ReturnType<typeof fixture>, event:ContextSignal, from=source) {
  sample.collect.mockResolvedValueOnce({ cursor:String(sample.collect.mock.calls.length+1), more:false, events:[event] })
  await sample.host.owner.call('context.collect',{ source:from },person)
}

it('pages only the same message, including equal-time edits and reversions, and follows later archives', async () => {
  const sample = fixture()
  const other = { ...source, channelId:'different' }
  for (const target of [source,other]) await sample.host.owner.call('context.source',{ ...configure,source:target },person)
  await save(sample,message)
  await save(sample,{ ...message, text:'another source' },other)
  await save(sample,{ ...message, text:'another source edited',updatedAt:2 },other)
  await save(sample,{ ...message,id:'unrelated',text:'not this message' })
  await save(sample,{ ...message,id:'unrelated',text:'unrelated change',updatedAt:2 })
  await save(sample,{ ...message,edited:true,updatedAt:1,text:'second' })
  const timeline = await sample.host.owner.call('context.history',{ source,recent:true,bodies:true,rich:'structured' },person)
  expect(timeline.events[0]).toMatchObject({ sequence:6,edited:true,updatedAt:1 })
  await save(sample,{ ...message,edited:true,updatedAt:2 })
  sample.reopen()
  const owner = sample.host.owner, request = { source, sequence:7, limit:2 }
  const first = await owner.call('context.versions',request,person)
  expect(first).toEqual({ source, sequence:7, next:6, versions:[
    { sequence:7, at:1, updatedAt:2, text:'first' },
    { sequence:6, at:1, updatedAt:1, text:'second' }
  ] })
  const last = { sequence:1,at:1,text:'first' }
  expect(await owner.call('context.versions',{ ...request,before:first.next! },person))
    .toEqual({ source,sequence:7,versions:[last],next:null })
  expect((await owner.call('context.versions',{ ...request,before:7 },person)).versions)
    .toEqual([first.versions[1],last])
  await save(sample,{ ...message,edited:true,updatedAt:3,text:'fourth' })
  await expect(owner.call('context.versions',request,person)).rejects.toMatchObject({ code:'INVALID_CONTROL_REQUEST' })
  const latest = await owner.call('context.versions',{ source,sequence:8 },person)
  expect(latest.versions.map(row=>row.sequence)).toEqual([8,7,6,1])
  expect(sample.collect).toHaveBeenCalledTimes(8)
})

it('picks up an older sequence retired on a second connection, excluding another sender and metadata', async () => {
  const sample = fixture(), owner = sample.host.owner
  await owner.call('context.source',{ ...configure,retention:'metadata' },person)
  await save(sample,{ ...message,text:'discarded' })
  await owner.call('context.source',configure,person)
  await save(sample,{ ...message,senderId:'other',updatedAt:2,text:'different sender' })
  await save(sample,{ ...message,updatedAt:3 })
  const other = { ...message,id:'other' }
  await save(sample,other)
  await save(sample,{ ...other,updatedAt:2,text:'last' })
  const page = await owner.call('context.versions',{source,sequence:3},person)
  expect(page.versions.map(row=>row.text)).toEqual(['first'])
  const writer = new ContextStore(sample.path)
  try {
    writer.append(writer.sources.access(source),writer.sources.checkpoint(source).cursor,{
      cursor:'external', more:false, events:[{ ...message,text:'latest',updatedAt:4 }]
    })
  } finally { writer.close() }
  const result = await owner.call('context.versions',{source,sequence:6},person)
  expect(result.versions.map(row=>row.text)).toEqual(['latest','first'])
})

it('rejects crossed sources, unauthorized agents, disabled or metadata policies, withdrawn and metadata-only heads', async () => {
  const sample = fixture(), owner = sample.host.owner
  const request = { source, sequence:2 }
  const other = { ...source, channelId:'second' }
  await owner.call('context.source',configure,person)
  await owner.call('context.source',{ ...configure,source:other },person)
  await save(sample,message)
  await save(sample,{ ...message, updatedAt:2, text:'edited' })
  await expect(owner.call('context.versions',{ ...request,source:other },person)).rejects.toMatchObject({ code:'INVALID_CONTROL_REQUEST' })
  await expect(owner.call('context.versions',request,{ ...person,agent:{ hostId:'local',agentSessionId:'bot' } })).rejects.toMatchObject(denied)
  for (const patch of [{ enabled:false },{ retention:'metadata' as const }]) {
    await owner.call('context.source',{ ...configure,...patch },person)
    await expect(owner.call('context.versions',request,person)).rejects.toMatchObject(denied)
  }
  await save(sample,{ ...message,id:'metadata' })
  await owner.call('context.source',configure,person)
  await expect(owner.call('context.versions',{ source,sequence:3 },person)).rejects.toMatchObject(denied)
  await save(sample,{ ...message,updatedAt:3,text:'',deleted:true })
  await expect(owner.call('context.versions',{ source,sequence:4 },person)).rejects.toMatchObject(denied)
})

it('projects stored structured bodies, excludes adapter and attachment fields, and bounds Unicode prefixes', async () => {
  const collect = vi.fn<UserContextChannel['collect']>(), resource = vi.fn()
  const sample = fixture(false,source.accountId,undefined,[{
    adapterId:source.adapterId, account:async()=>source.accountId, collect, resource, send:vi.fn(),
    messageParts(event) {
      if (event.kind === 'card' && event.text.includes('label')) return [
        { kind:'text',text:JSON.parse(event.text).label,format:'markdown' },
        { kind:'image', resourceId:'private-key',name:'photo' }
      ]
    }
  }])
  const owner = sample.host.owner
  await owner.call('context.source',configure,person)
  for (const [index,text] of ['{"raw":"hidden"}','{"label":"**before**","raw":"hidden"}','{"label":"after"}'].entries()) {
    collect.mockResolvedValueOnce({ cursor:String(index+1), more:false, events:[
      { ...message, text, kind:'card', updatedAt:index+1, resources:['private-key'] }
    ] })
    await owner.call('context.collect',{source},person)
  }
  const page = await owner.call('context.versions',{source,sequence:3},person)
  expect(page.versions[0]!.text).toContain('after')
  expect(page.versions[1]!.text).toContain('before')
  expect(page.versions[2]).toMatchObject({ text:'',truncated:true })
  expect(JSON.stringify(page)).not.toMatch(/private-key|hidden|\*\*|resources/)
  const prefix = 'a'.repeat(16_383)
  collect.mockResolvedValueOnce({cursor:'4',more:false,events:[{...message,id:'long',text:prefix+'🦋end'}]})
  await owner.call('context.collect',{source},person)
  const result = await owner.call('context.versions',{source,sequence:4},person)
  expect(result.versions).toEqual([{ sequence:4, at:1, text:prefix, truncated:true }])
  expect(resource).not.toHaveBeenCalled()
})

it('yields and rechecks policy during a large cold lookup, reuses it on warm reads and never projects unrelated rows', async () => {
  const sample = fixture()
  const owner = sample.host.owner
  await owner.call('context.source',configure,person)
  await save(sample,message)
  const db = new DatabaseSync(sample.path)
  try {
    db.exec(`WITH RECURSIVE positions(seq) AS (VALUES(2) UNION ALL SELECT seq+1 FROM positions WHERE seq<4096)
      INSERT INTO past_signals(seq,source,data)
      SELECT positions.seq,p.source,json_set(p.data,'$.id','other'||positions.seq)
      FROM positions CROSS JOIN personal_signals p`)
    db.exec('UPDATE personal_signals SET seq=4097')
  } finally { db.close() }
  await save(sample,{ ...message,updatedAt:3,text:'current' })
  const latest = await owner.call('context.history',{source,recent:true},person)
  const request = { source,sequence:latest.events[0]!.sequence }
  let count=0
  await expect(owner.call('context.versions',request,{ assertCurrent:async()=>{
    if (++count===2) await owner.call('context.source',{ ...configure,enabled:false },person)
  } })).rejects.toMatchObject(denied)
  await owner.call('context.source',configure,person)
  const assertCurrent = vi.fn(person.assertCurrent)
  const cold = await owner.call('context.versions',request,{assertCurrent})
  expect(cold.versions.map(row=>row.text)).toEqual(['current','first'])
  expect(assertCurrent.mock.calls.length).toBeGreaterThan(10)
  assertCurrent.mockClear()
  const prepare = vi.spyOn(DatabaseSync.prototype,'prepare')
  expect(await owner.call('context.versions',request,{assertCurrent})).toEqual(cold)
  expect(assertCurrent).toHaveBeenCalledOnce()
  const queries = prepare.mock.calls.map(([sql],i)=>({ sql,db:prepare.mock.contexts[i] as DatabaseSync }))
  prepare.mockRestore()
  const plans = queries.filter(({sql})=>sql.startsWith('SELECT')).flatMap(({sql,db})=>
    db.prepare('EXPLAIN QUERY PLAN '+sql).all().map(row=>String(row.detail)))
  expect(plans.some(detail=>/SEARCH e USING PRIMARY KEY .*source=.*native=.*seq/.test(detail))).toBe(true)
  expect(plans.some(detail=>/SEARCH p USING INTEGER PRIMARY KEY/.test(detail))).toBe(true)
  expect(plans.filter(detail=>/SCAN (?:e|p)\b|TEMP B-TREE/.test(detail))).toEqual([])
})

it('round trips edit text through the compiled CLI and the Unix owner without granting the authenticated agent', async () => {
  const registry = await rpcOwnerFixture(['private'])
  const sample = fixture()
  const server = new AgentMuxControlServer({ socketPath:join(registry.root,'versions.sock'),coreClients:registry.coreClients,userContext:sample.host.owner })
  try {
    await sample.host.owner.call('context.source',configure,person)
    await save(sample,message)
    await save(sample,{ ...message, updatedAt:2,text:'second' })
    await server.start()
    const input = { source,sequence:2,limit:2 }
    const agent = await connectAgentMuxRpc({endpoint:{transport:'unix',path:server.path},credentials:registry.credentials})
    try { await expect(agent.call('context.versions',input)).rejects.toMatchObject(denied) }
    finally { agent.dispose() }
    const reply = await runCompiledObjectCli(['--endpoint','unix:'+server.path,'context','versions','--input','-'],
      objectCliEnvironment(registry.root,{ HOME:registry.root,TMPDIR:registry.root }),JSON.stringify(input),30_000)
    expect(reply.code,reply.stdout+reply.stderr).toBe(0)
    expect(JSON.parse(reply.stdout)).toMatchObject({ok:true,operation:'context.versions',result:{ source,sequence:2,next:null,versions:[
      {sequence:2,text:'second'},{sequence:1,text:'first'}
    ] }})
    expect(sample.collect).toHaveBeenCalledTimes(2)
  } finally {
    await server.stop()
    await registry.close()
  }
},45_000)

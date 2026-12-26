import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ContextSignal, UserContextChannel } from '@agentmux/core'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { ContextMux } from '../src/context/amux/index.js'

const historySecond = 19_970 * 86_400
const person = { assertCurrent: async () => {} }
const agent = { ...person,agent:{hostId:'local',agentSessionId:'main'} }
const target = {spaceId:'mote',zoneId:'home',expectedResource:{hostId:'local',workspaceId:'a',workspacePath:'/a'}}
const source = { adapterId:'test',accountId:'user',channelId:'room' }
const settings = {source,enabled:true,retention:'full' as const}
const destination = {...source,channelId:'out'}
const input = {subscriptionId:'in'}
const grant = { ...input,source,userId:'local' as const,target }
const output = {subscriptionId:'out'}
const receive = {...grant,...output,source:destination}
const op = {...output,operationId:'operation'}
const proposal = {...op,source:destination,text:'approved copy',origin:{...input,sequence:1}}
const range = {from:1000,to:3000}
const message = (id: string, at = 1000): ContextSignal => ({
  id,at,kind:'text',senderId:'author',text:'X'.repeat(560),mentions:['sensitive'],resources:['attachment']
})
const deleted: ContextSignal = {id:'a',at:1000,kind:'text',senderId:'author',text:'',deleted:true,updatedAt:4100}
const page = (cursor: string,...events:ContextSignal[]) => ({cursor,more:false,events})
const close: Array<() => unknown> = []
afterEach(async () => { for (const f of close.splice(0).reverse()) await f() })
function fixture() {
  const root = mkdtempSync(join(tmpdir(),'ctx-'))
  const path = join(root,'user-context.sqlite')
  const collect = vi.fn<UserContextChannel['collect']>()
  const send = vi.fn<NonNullable<UserContextChannel['send']>>(async (_source,_body,check) => {
    await check()
    return {messageId:'receipt'}
  })
  const open = () => new ContextMux({
    path, profile:vi.fn(), authorize:async t => t.spaceId,
    channels:[{adapterId:'test',account:async()=>source.accountId,collect,send,capabilities:['account','send','range','history'],
      openWindow:(_source,cursor,range)=>range?'range':cursor?'restart':'live'}]
  })
  let current=open()
  close.push(()=>rmSync(root,{recursive:true,force:true}),()=>current.close())
  return { root,path,collect,send,get owner(){return current},restart(){current.close();current=open()} }
}

it('keeps private versions out of existing grants until the shared connector confirms them, including tombstones',async()=>{
  const f=fixture()
  await f.owner.call('context.subscribe',grant,person)
  await f.owner.call('context.source',settings,person)
  f.collect.mockResolvedValueOnce(page('shared',message('a')))
    .mockResolvedValueOnce(page('private',{...deleted,parentId:'private-parent'}))
    .mockResolvedValueOnce(page('shared2',deleted))
    .mockResolvedValueOnce(page('shared3',message('a')))
  await f.owner.call('context.sync',input,agent)
  await f.owner.call('context.review',{...input,sequence:1},agent)
  await f.owner.call('context.collect',{source,range},person)
  expect(await f.owner.call('context.events',input,agent)).toMatchObject({events:[],subscription:{pending:false}})
  await expect(f.owner.call('context.read',{...input,sequence:1},agent)).rejects.toThrow()
  await expect(f.owner.call('context.item',{source,sequence:1},person)).rejects.toThrow()
  await f.owner.call('context.sync',input,agent)
  expect((await f.owner.call('context.events',input,agent)).events).toEqual([{...deleted,sequence:3,truncated:false}])
  await f.owner.call('context.review',{...input,sequence:3},agent)
  f.restart()
  expect((await f.owner.call('context.sync',input,agent)).pending).toBe(false)
  expect((await f.owner.call('context.item',{source,sequence:3},person)).event).toEqual(deleted)
})

it('uses full and receiving defaults while a metadata grant only narrows the Mote reader',async()=>{
  const f=fixture()
  f.collect.mockResolvedValueOnce(page('shared',message('full')))
    .mockResolvedValueOnce(page('metadata',message('metadata')))
  await f.owner.call('context.subscribe',grant,person)
  const defaultGrant=(await f.owner.call('context.ls',{target},person)).subscriptions[0]!
  expect(defaultGrant).toMatchObject({receiving:true,active:true})
  expect(defaultGrant.scope).toBeUndefined()
  await f.owner.call('context.sync',input,agent)
  expect((await f.owner.call('context.events',input,agent)).events[0]!.text).toBe('X'.repeat(240))
  expect((await f.owner.call('context.read',{...input,sequence:1},agent)).event.text).toHaveLength(560)

  const metadataSource={...source,channelId:'metadata-room'}
  const metadata={...grant,subscriptionId:'metadata',source:metadataSource,scope:{read:'metadata' as const}}
  await f.owner.call('context.source',{...settings,source:metadataSource},person)
  await f.owner.call('context.subscribe',metadata,person)
  await f.owner.call('context.sync',{subscriptionId:'metadata'},agent)
  const metadataEvents=(await f.owner.call('context.events',{subscriptionId:'metadata'},agent)).events
  expect(metadataEvents[0]).toMatchObject({id:'metadata',text:''})
  await expect(f.owner.call('context.read',{subscriptionId:'metadata',sequence:1},agent)).rejects.toThrow()
  expect((await f.owner.call('context.history',{source:metadataSource},person)).events[0]!.text).toBe('X'.repeat(240))
})

it('revoking the last subscription cannot create personal authority, and an explicit opt-in survives independent revoke',async()=>{
  const f=fixture()
  await f.owner.call('context.subscribe',grant,person)
  await f.owner.call('context.revoke',input,person)
  await expect(f.owner.call('context.sync',input,agent)).rejects.toThrow()
  await expect(f.owner.call('context.collect',{source},person)).rejects.toThrow()
  expect((await f.owner.call('context.sources',{},person)).sources).toEqual([])
  await f.owner.call('context.source',settings,person)
  await f.owner.call('context.subscribe',{...grant,subscriptionId:'second'},person)
  await f.owner.call('context.revoke',{subscriptionId:'second'},person)
  f.collect.mockResolvedValueOnce(page('1',message('manual')))
  await f.owner.call('context.collect',{source},person)
  expect(f.collect).toHaveBeenCalledOnce()
  expect((await f.owner.call('context.history',{source},person)).events[0]!.id).toBe('manual')
})

it.each(['finish', 'cancel'])('keeps a failed regular cursor while importing independent dates (%s)', async outcome => {
  const f = fixture()
  const origin = await f.owner.call('context.source', settings, person)
  f.collect.mockRejectedValueOnce(Error('regular page unavailable'))
    .mockRejectedValueOnce(Error('date page unavailable'))
  const failed = await f.owner.call('context.collect', { source, expectedRevision: origin.revision }, person)
  expect(failed).toMatchObject({ coverage: 'partial', issue: expect.any(String), more: false, range: null })
  await expect(f.owner.call('context.collect', { source, range, expectedRevision: origin.revision }, person)).rejects.toThrow()
  await expect(f.owner.call('context.collect', { source, range }, agent)).rejects.toThrow()

  const retry = await f.owner.call('context.collect', { source, range, expectedRevision: failed.revision }, person)
  expect(retry).toMatchObject({ coverage: 'partial', issue: expect.any(String), more: false, range })
  f.restart()
  await expect(f.owner.call('context.collect', { source, range: { ...range, to: 2000 } }, person)).rejects.toThrow()
  expect(f.collect.mock.calls.map(call => call[1])).toEqual(['live', 'range'])

  if (outcome === 'finish') {
    f.collect.mockResolvedValueOnce(page('dated-end', message('archive')))
    expect(await f.owner.call('context.collect', { source, expectedRevision: retry.revision }, person))
      .toMatchObject({ range, coverage: 'unknown', issue: null, page: { received: 1, written: 1 } })
  } else {
    await f.owner.call('context.source', { ...settings, cancelRange: range, expectedRevision: retry.revision }, person)
  }
  f.restart()
  f.collect.mockResolvedValueOnce({ ...page('next'), more: true }).mockRejectedValueOnce(Error('continuation unavailable'))
  const first = await f.owner.call('context.collect', { source }, person)
  expect(f.collect.mock.calls.at(-1)?.[1]).toBe('live')
  expect(first).toMatchObject({ more: true, range: null })
  // A continuation, even a failed one, must never be replaced by new dates.
  await expect(f.owner.call('context.collect', { source, range }, person)).rejects.toThrow()
  expect(await f.owner.call('context.collect', { source }, person)).toMatchObject({ more: true, issue: expect.any(String) })
  await expect(f.owner.call('context.collect', { source, range }, person)).rejects.toThrow()
  expect(f.collect.mock.calls.slice(-2).map(call => call[1])).toEqual(['live', 'next'])
})

it('ends only the requested stuck backfill and resumes the original live position without marking a gap complete',async()=>{
  const f=fixture()
  await f.owner.call('context.source',settings,person)
  const retryAt = Date.now()+60000
  f.collect.mockResolvedValueOnce(page('first',message('a')))
    .mockRejectedValueOnce(Object.assign(new Error('secret'),{retryAt}))
    .mockResolvedValueOnce(page('second',message('b')))
  await f.owner.call('context.collect',{source},person)
  const failed=await f.owner.call('context.collect',{source,range},person)
  expect(failed.issue).toContain(new Date(retryAt).toISOString())
  expect(failed.issue).not.toContain('secret')
  f.restart()
  await expect(f.owner.call('context.source',{...settings,cancelRange:{...range,to:2000}},person)).rejects.toThrow()
  await expect(f.owner.call('context.source',{...settings,cancelRange:range},agent)).rejects.toThrow()
  expect(await f.owner.call('context.source',{...settings,cancelRange:range},person)).toMatchObject({range:null,issue:null,coverage:'unknown'})
  await f.owner.call('context.collect',{source},person)
  expect(f.collect.mock.calls.map(c=>c[1])).toEqual(['live','range','first'])
  expect((await f.owner.call('context.history',{source},person)).events.map(e=>e.id)).toEqual(['a','b'])
})

it('uses the original creation interval, bounds fields, skips platform reads and does not let retries widen a grant',async()=>{
  const f=fixture()
  await f.owner.call('context.source',settings,person)
  f.collect.mockResolvedValueOnce(page('archive',message('before',999),message('start'),message('end',3000)))
  await f.owner.call('context.collect',{source},person)
  for (const read of ['metadata','summary','full'] as const) {
    const ref={subscriptionId:read}
    await f.owner.call('context.subscribe',{...grant,...ref,scope:{read,range}},person)
    await expect(f.owner.call('context.subscribe',{...grant,...ref},person)).rejects.toThrow()
    expect((await f.owner.call('context.sync',ref,agent)).pending).toBe(true)
    const {events}=await f.owner.call('context.events',ref,agent)
    expect(events.map(e=>e.id)).toEqual(['start'])
    expect(events[0]!.text).toBe(read==='full'?'X'.repeat(240):'')
    if (read==='full') expect((await f.owner.call('context.read',{...ref,sequence:2},agent)).event.text).toHaveLength(560)
    else {
      expect(events[0]).not.toHaveProperty('resources')
      expect(events[0]).not.toHaveProperty('mentions')
      await expect(f.owner.call('context.read',{...ref,sequence:2},agent)).rejects.toThrow()
    }
    await expect(f.owner.call('context.review',{...ref,sequence:3},agent)).rejects.toThrow()
    expect((await f.owner.call('context.review',{...ref,sequence:2},agent)).pending).toBe(false)
    await f.owner.call('context.revoke',ref,person)
  }
  expect(f.collect).toHaveBeenCalledOnce()
})

it('preserves microsecond ordering and late arrivals across restart and stale replay',async()=>{
  const f=fixture(), edit=(us:number)=>({...message('a'),updatedAt:1000,updatedAtUs:us,text:String(us)})
  await f.owner.call('context.source',settings,person)
  f.collect.mockResolvedValueOnce(page('v1',message('a')))
    .mockResolvedValueOnce(page('v2',edit(1000100),edit(1000101)))
    .mockResolvedValueOnce(page('v3',edit(1000100),message('a'),message('late',900)))
  await f.owner.call('context.collect',{source},person)
  await f.owner.call('context.collect',{source},person)
  f.restart()
  await f.owner.call('context.collect',{source},person)
  expect((await f.owner.call('context.history',{source},person)).events.map(e=>[e.sequence,e.id,e.updatedAtUs]))
    .toEqual([[3,'a',1000101],[4,'late',undefined]])
})

async function setupDisclosure() {
  const f=fixture()
  await f.owner.call('context.subscribe',grant,person)
  await f.owner.call('context.subscribe',receive,person)
  f.collect.mockResolvedValueOnce(page('first',message('a')))
  await f.owner.call('context.sync',input,agent)
  return f
}

it('binds disclosure and separate send approval to the exact audience and original version in real CLI and RPC',async()=>{
  const f=await setupDisclosure()
  const server=new AgentMuxControlServer({socketPath:join(f.root,'s.sock'),coreClients:()=>[],userContext:f.owner})
  await server.start()
  close.push(()=>server.stop())
  const cli=async(name:string,body:unknown)=>{
    const r=await runCompiledObjectCli(['--endpoint','unix:'+server.path,'context',name,'--input','-'],objectCliEnvironment(f.root),JSON.stringify(body),30000)
    expect(r.code,r.stdout+r.stderr).toBe(0)
    return JSON.parse(r.stdout).result
  }
  await expect(f.owner.call('context.approve',proposal,person)).rejects.toThrow()
  await expect(f.owner.call('context.disclose',proposal,agent)).rejects.toThrow()
  expect((await cli('disclose',proposal)).status).toBe('disclosed')
  expect((await f.owner.call('context.send',op,agent)).status).toBe('disclosed')
  expect(f.send).not.toHaveBeenCalled()
  await expect(f.owner.call('context.approve',{...proposal,text:'altered'},person)).rejects.toThrow()
  await expect(f.owner.call('context.approve',{...op,source:destination,text:proposal.text},person)).rejects.toThrow()
  expect((await cli('approve',proposal)).status).toBe('approved')
  expect((await cli('send',op)).status).toBe('sent')
  expect((await cli('inspect',op)).origin).toEqual(proposal.origin)
  expect(f.send).toHaveBeenCalledOnce()
  expect(f.send.mock.calls[0]!.slice(0,2)).toEqual([destination,{operationId:op.operationId,text:proposal.text}])
},60000)

it('checks the revision at the external write boundary and never retries an uncertain delivery after revocation',async()=>{
  const f=await setupDisclosure()
  await f.owner.call('context.disclose',proposal,person)
  await f.owner.call('context.approve',proposal,person)
  const write=vi.fn()
  f.collect.mockResolvedValueOnce(page('changed',{...message('a'),updatedAt:3000}))
  f.send.mockImplementationOnce(async(_s,_body,check)=>{
    await f.owner.call('context.sync',input,agent)
    await check()
    write()
    return {messageId:'wrong'}
  })
  await expect(f.owner.call('context.send',op,agent)).rejects.toThrow()
  expect(write).not.toHaveBeenCalled()
  const fresh={...proposal,operationId:'fresh',origin:{...input,sequence:2}}
  await f.owner.call('context.disclose',fresh,person)
  await f.owner.call('context.approve',fresh,person)
  f.send.mockImplementationOnce(async(_s,_body,check)=>{
    await check()
    write()
    throw new Error('unconfirmed')
  })
  const action={...output,operationId:fresh.operationId}
  expect((await f.owner.call('context.send',action,agent)).status).toBe('unknown')
  await f.owner.call('context.revoke',input,person)
  f.restart()
  expect((await f.owner.call('context.inspect',op,person)).status).toBe('revoked')
  expect((await f.owner.call('context.inspect',action,person)).status).toBe('unknown')
  expect((await f.owner.call('context.send',action,agent)).status).toBe('unknown')
  expect(write).toHaveBeenCalledOnce()
})

it('keeps an ordinary grant and its pending check off the same source’s private archive even at 61000 items',async()=>{
  const f=fixture()
  await f.owner.call('context.subscribe',grant,person)
  await f.owner.call('context.source',settings,person)
  const db = new DatabaseSync(f.path)
  try {
    async function observe() {
      const trace=vi.spyOn(DatabaseSync.prototype,'prepare')
      const result=await f.owner.call('context.events',input,agent)
      const queries=trace.mock.calls.map(([sql])=>sql)
      trace.mockRestore()
      expect(result).toMatchObject({events:[],subscription:{pending:false}})
      // Observe both pending and page access in the executed plans, independent of SQL spelling.
      const plan=queries.flatMap(sql=>db.prepare('EXPLAIN QUERY PLAN '+sql).all().map(row=>String(row.detail)))
      expect(plan).toEqual(expect.arrayContaining([
        expect.stringMatching(/SEARCH .* USING COVERING INDEX by_channel\b/),
        expect.stringMatching(/SEARCH .* USING INDEX by_channel\b/)
      ]))
      expect(plan.filter(step=>/SCAN |personal_signals|by_personal|TEMP B-TREE/.test(step))).toEqual([])
      return queries.length
    }
    const baseline=await observe()
    db.prepare(`WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<61000)
      INSERT INTO personal_signals(seq,source,native,data) SELECT n,?,n,json_object('id',n,'at',n) FROM ids`)
      .run(JSON.stringify(source))
    const before=db.prepare('PRAGMA data_version').get()
    expect(await observe()).toBe(baseline)
    expect(db.prepare('PRAGMA data_version').get()).toEqual(before)
  } finally {db.close()}
})

it('does not disclose another Mote’s record or an item available only as a preview',async()=>{
  const f=await setupDisclosure()
  const another={subscriptionId:'elsewhere'}
  await f.owner.call('context.subscribe',{...grant,...another,target:{...target,spaceId:'other'}},person)
  await expect(f.owner.call('context.disclose',{...proposal,origin:{...another,sequence:1}},person)).rejects.toThrow()
  await f.owner.call('context.revoke',input,person)
  const summary={subscriptionId:'preview'}
  await f.owner.call('context.subscribe',{...grant,...summary,scope:{read:'summary'}},person)
  await expect(f.owner.call('context.disclose',{...proposal,origin:{...summary,sequence:1}},person)).rejects.toThrow()
  expect(f.send).not.toHaveBeenCalled()
})

it('exposes only plain text in restricted summaries from both production user adapters', async()=>{
  const root=mkdtempSync(join(tmpdir(),'summary-'))
  const owner=new ContextMux({path:join(root,'local.sqlite'),profile:vi.fn(),authorize:async()=>target.spaceId})
  close.push(()=>rmSync(root,{recursive:true,force:true}),()=>owner.close(),()=>{vi.unstubAllEnvs();vi.unstubAllGlobals()})
  for (const [platform, credential] of Object.entries({feishu:'fixture-user',slack:'xoxp-virtual'})) {
    vi.stubEnv('AGENTMUX_'+platform.toUpperCase()+'_USER_TOKEN_FILE',undefined)
    writeFileSync(join(root,platform+'-user-token'),credential,{mode:0o600})
  }
  const start=historySecond * 1000
  const range={from:start,to:start+1000}
  const feishu={adapterId:'feishu',accountId:'ou_user',channelId:'oc_chat'}
  const slack={adapterId:'slack',accountId:'T12:U12',channelId:'C12'}
  vi.stubGlobal('fetch',vi.fn(async (url:string)=>{
    const path=new URL(url).pathname
    if (path.endsWith('/user_info')) return Response.json({code:0,data:{open_id:feishu.accountId}})
    if (path.endsWith('/auth.test')) return Response.json({ok:true,team_id:'T12',user_id:'U12'})
    if (path.endsWith('/conversations.history')) return Response.json({ok:true,has_more:false,messages:[
      {ts:`${historySecond}.300000`,user:'U1',type:'message',text:'plain'},
      {ts:`${historySecond}.200000`,user:'U1',type:'message',text:'<@U99>'},
      {ts:`${historySecond}.100000`,user:'U1',type:'message',text:'<@U99> attachment',files:[{id:'F99'}]}]})
    if (!path.endsWith('/messages')) throw new Error('Unexpected route')
    const item={chat_id:feishu.channelId,create_time:String(start),sender:{id:'ou_author'}}
    return Response.json({code:0,data:{has_more:false,items:[
      {...item,message_id:'image',msg_type:'image',body:{content:'{"image_key":"img_secret"}'}},
      {...item,message_id:'post',msg_type:'post',body:{content:'{"content":[[{"tag":"at","user_id":"ou_hidden"}]]}'}},
      {...item,message_id:'plain',msg_type:'text',body:{content:'{"text":"plain"}'}}
    ]}})
  }))
  for (const source of [feishu,slack]) {
    const ref={subscriptionId:source.adapterId}
    await owner.call('context.source',{...settings,source},person)
    expect((await owner.call('context.collect',{source,range},person)).issue).toBeNull()
    await owner.call('context.subscribe',{...grant,...ref,source,scope:{read:'summary',range}},person)
    const summary=await owner.call('context.events',ref,agent)
    expect(summary.events.map(e=>e.text)).toEqual(['','','plain'])
    expect(JSON.stringify(summary)).not.toMatch(/img_secret|ou_hidden|U99|F99/)
    const original=await owner.call('context.history',{source},person)
    expect(JSON.stringify(original)).toContain(source===feishu?'img_secret':'<@U99>')
  }
})

it('denies reading a revoked unexecuted disclosure via either destination receipt while keeping local evidence',async()=>{
  const f=await setupDisclosure()
  await f.owner.call('context.disclose',proposal,person)
  await f.owner.call('context.revoke',input,person)
  f.restart()
  for (const method of ['context.inspect','context.send'] as const)
    await expect(f.owner.call(method,op,agent)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  expect(await f.owner.call('context.inspect',op,person)).toMatchObject({text:proposal.text,status:'revoked'})
  expect(f.send).not.toHaveBeenCalled()
})

it('keeps original time for an edited or withdrawn item whose later page contradicts its creation time',async()=>{
  const f=fixture()
  await f.owner.call('context.source',settings,person)
  f.collect.mockResolvedValueOnce(page('first',message('a',999)))
    .mockResolvedValueOnce(page('edit',{...message('a',1500),updatedAt:2400}))
    .mockResolvedValueOnce(page('withdrawn',deleted))
  await f.owner.call('context.collect',{source},person)
  await f.owner.call('context.subscribe',{...grant,scope:{read:'full',range}},person)
  for (const version of [2,3]) {
    await f.owner.call('context.collect',{source,range},person)
    expect((await f.owner.call('context.events',input,agent)).events).toEqual([])
    const item=await f.owner.call('context.item',{source,sequence:version},person)
    expect(item.event.at).toBe(999)
    if (version===3) expect(item.event).toMatchObject({deleted:true,text:''})
  }
})

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import type { ContextSignal, ContextSource } from '@agentmux/core'
import { ContextMux } from '../src/context/amux/index.js'
import { ContextStore } from '../src/context/store.js'

const source = { adapterId:'synthetic', accountId:'original', channelId:'room' }
const other = { ...source, accountId:'another' }
const person = { assertCurrent: async () => {} }
const cleanup: (() => void)[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0).reverse()) close()
})

function signal(id: string, at = 2): ContextSignal {
  return { id, at, kind:'text', senderId:'sender', text:'body '+id, automationEvent:'mention' }
}
function setup() {
  const dir = mkdtempSync(join(tmpdir(),'personal-reader-'))
  cleanup.push(() => rmSync(dir,{recursive:true,force:true}))
  const path = join(dir,'context.sqlite')
  const open = () => {
    const store = new ContextStore(path)
    const owner = new ContextMux({path, channels:[], authorize:vi.fn(), profile:vi.fn()},store)
    let closed = false
    const close = () => {
      if (!closed) owner.close()
      closed = true
    }
    cleanup.push(close)
    return { store, owner, close }
  }
  const { store, owner, close } = open()
  function add(value: ContextSource, retention:'metadata'|'full'='full') {
    store.sources.configure({source:value,enabled:true,retention})
  }
  add(source)
  const db = new DatabaseSync(path)
  cleanup.push(() => db.close())
  function watch(subscriptionId: string, value = source) {
    const target = { spaceId:'mote', zoneId:subscriptionId, expectedResource:{hostId:'local',workspaceId:'home',workspacePath:'/fixture'} }
    store.grant({userId:'local',subscriptionId,source:value,target},subscriptionId)
    const rule = { event:'mention' as const,thread:'shared' as const,prompt:'Verify privately',debounceMs:1000,maxWaitMs:30000,revision:0 }
    store.hooks.set({target,subscriptionId,enabled:true,rule},subscriptionId,()=>true)
    db.prepare('UPDATE hook_rules SET start=0 WHERE subscription=?').run(subscriptionId)
    let prior: string | null = null
    const sub = store.get(subscriptionId).subscription
    return (events:ContextSignal[]) => {
      const cursor = (prior ?? '')+'x'
      store.hooks.rules!.page(sub,'scope',prior,cursor,false,events)
      prior = cursor
    }
  }
  return { db, owner, store, watch, open, close, add }
}

it('merges both stores in descending local order without changing revisions or expanding the default response', async () => {
  const { owner, store, watch, add } = setup()
  add(other,'metadata')
  const input = { source, recent:true } as const
  const before = await owner.call('context.sources',{ previews:true },person)
  expect(before.sources.every(entry => !('latest' in entry))).toBe(true)
  const push = watch('sub')
  push([signal('platform',77)])
  const long = { ...signal('older',1), text:'x'.repeat(250), mentions:['hidden'], resources:['private'] }
  store.append(store.sources.access(source),null,{cursor:'a',more:false,events:[long]})
  store.append(store.sources.access(other),null,{cursor:'a',more:false,events:[signal('older')]})
  const plain = await owner.call('context.sources',{},person)
  const list = await owner.call('context.sources',{previews:true},person)
  expect(list.sources.map(({latest:_,...item})=>item)).toEqual(plain.sources)
  const exact = await owner.call('context.sources',{source, previews:true},person)
  const latest = exact.sources[0]!.latest!
  expect(latest).toEqual({id:'older',kind:'text',senderId:'sender',text:'x'.repeat(240),at:1,truncated:true,sequence:2})
  expect(list.sources.find(s=>s.source.accountId===source.accountId)).toEqual(exact.sources[0])
  expect(list.sources.find(s=>s.source.accountId===other.accountId)?.latest).toMatchObject({sequence:3,retained:'metadata',text:''})
  expect((await owner.call('context.history',{source},person)).events.map(v=>[v.id,v.hooks]))
    .toEqual([['platform',undefined],['older',undefined]])
  const first = await owner.call('context.history',{...input,limit:1},person)
  expect(first.next).toBe(2)
  const next = await owner.call('context.history',{...input,limit:1,after:first.next!},person)
  expect(next.events[0]).toMatchObject({id:'platform',sequence:1,hooks:[{receiptId:1,subscriptionId:'sub',event:'mention',status:'pending'}]})
  expect(next.next).toBeNull()
  expect(await owner.call('context.history',{...input,range:{from:77,to:78}},person)).toEqual(next)
  const agent = { ...person, agent:{hostId:'local',agentSessionId:'main'} }
  await expect(owner.call('context.history',input,agent)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  await expect(owner.call('context.sources',{previews:true},agent)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
})

it('reports saved event times across current versions after a legacy reopen without changing the source revision', async () => {
  const { owner, store, db, add, watch, open, close } = setup()
  const empty = store.sources.info(source)
  expect(empty.savedSpan).toBeNull()
  const push = watch('sub')
  push([signal('live', 40)])
  const single = store.sources.info(source, { expectedRevision: empty.revision })
  expect(single).toEqual({ ...empty, savedSpan: { earliestAt: 40, latestAt: 40 } })

  add(other, 'metadata')
  store.append(store.sources.access(other), null, { cursor: 'a', more: false, events: [signal('old', 1)] })
  expect(store.sources.info(other).savedSpan).toEqual({ earliestAt: 1, latestAt: 1 })
  store.append(store.sources.access(source), null, { cursor: 'b', more: false, events: [signal('old', 10), signal('middle', 20)] })
  const mixed = store.sources.info(source)
  expect(mixed.savedSpan).toEqual({ earliestAt: 10, latestAt: 40 })
  push([{ ...signal('old', 99), text: '', deleted: true }])
  expect(store.sources.info(source)).toEqual(mixed)
  push([signal('early', 5)])
  store.append(store.sources.access(source), 'b', { cursor: 'c', more: false, events: [signal('later', 60), signal('last', 21)] })
  const saved = store.sources.info(source)
  expect(saved.savedSpan).toEqual({ earliestAt: 5, latestAt: 60 })
  expect((await owner.call('context.sources', { source, previews: true }, person)).sources[0])
    .toMatchObject({ ...saved, latest: { at: 21 } })
  // Old archives lack the two expression indexes. A retired version cannot widen the span.
  close()
  db.exec(`DROP INDEX by_channel_at; DROP INDEX by_personal_at;
    UPDATE past_signals SET data = json_set(data, '$.at', 0);
    UPDATE personal_signals SET data = 'invalid' WHERE seq =
      (SELECT seq FROM personal_signals WHERE native='old')`)
  expect(db.prepare('SELECT seq FROM past_signals').get()).toBeDefined()
  const reopened = open()
  expect((await reopened.owner.call('context.sources', { source }, person)).sources).toEqual([saved])
  expect(reopened.store.sources.info(source, { expectedRevision: saved.revision })).toEqual(saved)
  const { sources } = await reopened.owner.call('context.sources', { previews: true }, person)
  const unreadable = sources.find(row=>row.source.accountId === other.accountId)
  expect(unreadable).toMatchObject({ source: other })
  expect(unreadable).not.toHaveProperty('savedSpan')
  expect(unreadable).not.toHaveProperty('latest')
  expect(sources.find(row=>row.source.accountId === source.accountId)).toMatchObject({ ...saved, latest: { at: 21 } })
})

it('associates only actual hit versions with their original batches, including after reopening', async () => {
  const { owner, watch, db, open, close } = setup()
  const push = watch('one')
  const input = {source,recent:true} as const
  push([signal('one'), { ...signal('other'), automationEvent:'group' }, signal('two')])
  const first = (await owner.call('context.history',input,person)).events
  expect(first.map(v=>v.id)).toEqual(['two','other','one'])
  expect(first[0]!.hooks).toEqual(first[2]!.hooks)
  expect(first[0]!.hooks).toMatchObject([{at:expect.any(Number),receiptId:1,event:'mention',status:'pending',subscriptionId:'one'}])
  expect(first[1]!.hooks).toBeUndefined()
  db.exec("UPDATE hook_batches SET status='accepted' WHERE id=1")
  expect((await owner.call('context.history',input,person)).events[0]!.hooks?.[0]?.status).toBe('accepted')
  push([{ ...signal('one'), edited:true, updatedAt:3, text:'changed' }, { ...signal('two'), deleted:true, text:'' }])
  expect((await owner.call('context.history',input,person)).events.map(v=>[v.id,v.text,v.hooks]))
    .toEqual([['two','',undefined],['one','changed',undefined],['other','body other',undefined]])
  expect((await owner.call('context.sources',{previews:true},person)).sources[0]?.latest).toMatchObject({id:'two',deleted:true,text:''})
  push([signal('three')])
  db.exec('DROP INDEX hook_versions')
  close()
  const reloaded = open()
  expect((await reloaded.owner.call('context.history',input,person)).events[0]).toMatchObject({id:'three',hooks:[{receiptId:2}]})
})

it('limits receipts per version and keeps preview and batch lookups indexed as the archive grows', async () => {
  const { owner, db, add, watch } = setup()
  for (let i=0;i<52;i++) add({...source,channelId:'zz'+i})
  for (let i=1;i<=6;i++) watch('watch'+i)([signal('shared')])
  db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 10000)
    INSERT INTO personal_signals(seq,source,native,data)
    SELECT i+1,(SELECT source FROM signals LIMIT 1),'m'||i,json_object('id','m'||i,'kind','text','senderId','a','at',10001-i,'text','stored') FROM n`)
  const state = db.prepare('PRAGMA data_version').get()
  const prepare = vi.spyOn(DatabaseSync.prototype,'prepare')
  const list = await owner.call('context.sources',{previews:true},person)
  expect(list.sources).toHaveLength(50)
  expect(list.next).toEqual(list.sources.at(-1)?.source)
  expect(list.sources[0]?.latest?.sequence).toBe(10001)
  expect(list.sources[0]?.savedSpan).toEqual({ earliestAt: 1, latestAt: 10000 })
  expect(prepare.mock.calls).toHaveLength(1)
  const sourcePlan = db.prepare('EXPLAIN QUERY PLAN '+prepare.mock.calls[0]![0]).all().map(row=>String(row.detail))
  expect(sourcePlan.filter(step=>/SEARCH .*COVERING INDEX by_personal_at /.test(step))).toHaveLength(2)
  expect(sourcePlan.filter(step=>/SEARCH .*COVERING INDEX by_channel_at /.test(step))).toHaveLength(2)
  prepare.mockClear()
  const page = await owner.call('context.history',{source,recent:true,after:21,limit:20},person)
  const statements = prepare.mock.calls.map(([sql])=>sql)
  prepare.mockRestore()
  expect(db.prepare('PRAGMA data_version').get()).toEqual(state)
  const matches = page.events.at(-1)!
  expect(matches.hooks?.map(hit=>hit.receiptId)).toEqual([6,5,4,3,2])
  expect(matches.moreHooks).toBe(true)
  expect(page.events.slice(0,-1).every(event => !event.hooks)).toBe(true)
  const plans = sourcePlan.concat(statements.flatMap(sql => db.prepare('EXPLAIN QUERY PLAN '+sql).all().map(row=>String(row.detail))))
  expect(plans.filter(step=>/SEARCH .*INDEX (?:by_personal|by_channel) /.test(step))).toHaveLength(4)
  expect(plans.some(step=>/SEARCH .*INDEX hook_versions /.test(step))).toBe(true)
  expect(plans.filter(step=>/SCAN (?:signals|personal_signals|hook_hits)\b|TEMP B-TREE/.test(step))).toEqual([])
})

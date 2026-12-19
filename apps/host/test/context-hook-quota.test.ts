import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ContextSignal } from '@agentmux/core'
import { ContextStore } from '../src/context/store.js'

const source = { adapterId: 'synthetic', accountId: 'person', channelId: 'room' }
const target = { spaceId: 'mote', zoneId: 'home', expectedResource: { hostId: 'local', workspaceId: 'homes', workspacePath: '/synthetic' } }
const rule = { event:'mention' as const, thread:'shared' as const, prompt:'Review the request', debounceMs:0, maxWaitMs:30000, revision:0 }
const cleanup: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const path of cleanup.splice(0)) rmSync(path,{recursive:true,force:true})
})

function openPath() {
  const root = mkdtempSync(join(tmpdir(),'mote-context-hook-quota-'))
  cleanup.push(root)
  return join(root,'context.sqlite')
}

function signal(id: string, deleted = false): ContextSignal & { automationEvent: 'mention' } {
  return { id, kind:'text', senderId:'sender', at:2, text:deleted ? '' : 'private body',
    ...(deleted ? { deleted:true as const } : {}), automationEvent:'mention' }
}

function configure(path: string, quotaBytes?: number) {
  const store = new ContextStore(path,quotaBytes)
  store.sources.configure({source,enabled:true,retention:'full'})
  store.grant({userId:'local',subscriptionId:'first',source,target},'mote')
  store.hooks.set({target,subscriptionId:'first',enabled:true,rule},'mote',()=>true)
  const db = new DatabaseSync(path)
  db.exec("UPDATE hook_rules SET start=0 WHERE subscription='first'")
  db.close()
  return { store, subscription:store.get('first').subscription }
}

function counts(path: string) {
  const db = new DatabaseSync(path,{readOnly:true})
  try {
    return {
      signals:Number(db.prepare('SELECT count(*) AS n FROM signals').get()?.n),
      ready:Number(db.prepare('SELECT count(*) AS n FROM context_ready').get()?.n),
      batches:Number(db.prepare('SELECT count(*) AS n FROM hook_batches').get()?.n),
      hits:Number(db.prepare('SELECT count(*) AS n FROM hook_hits').get()?.n),
      cursor:db.prepare('SELECT cursor FROM hook_watches WHERE subscription=?').get('first')?.cursor ?? null,
      issue:db.prepare('SELECT issue FROM hook_watches WHERE subscription=?').get('first')?.issue ?? null
    }
  } finally { db.close() }
}

it('shares ContextStore quota admission across Hook page and regular collection semantics', () => {
  const path = openPath()
  const constrained = configure(path,1)
  const rules = constrained.store.hooks.rules!
  const sub = constrained.subscription

  const empty = rules.page(sub,'scope',null,'empty',false,[])
  expect(empty).toMatchObject({advance:true})
  expect(counts(path)).toMatchObject({cursor:'empty',issue:null,signals:0,ready:0,batches:0,hits:0})

  rules.page(sub,'scope','empty','deleted',false,[signal('removed',true)])
  expect(counts(path)).toMatchObject({cursor:'deleted',issue:null,signals:1,ready:0,batches:0,hits:0})

  const beforeCost = vi.spyOn(DatabaseSync.prototype,'prepare')
  const mixed = rules.page(sub,'scope','deleted','mixed',false,[signal('removed-2',true),signal('new')])
  const quotaQueries = beforeCost.mock.calls.filter(([sql]) => String(sql).includes('SELECT count(*)'))
  const quotaProbes = beforeCost.mock.calls.filter(([sql]) => String(sql).includes('PRAGMA page_'))
  beforeCost.mockRestore()
  expect(mixed).toMatchObject({advance:false,issue:expect.stringMatching(/quota/i)})
  expect(quotaQueries).toEqual([])
  expect(quotaProbes).toHaveLength(2)
  expect(counts(path)).toMatchObject({cursor:'deleted',issue:expect.stringMatching(/quota/i),signals:2,ready:0,batches:0,hits:0})

  constrained.store.close()
  const recoveredStore = new ContextStore(path)
  const recoveredRules = recoveredStore.hooks.rules!
  const recoveredPage = recoveredRules.page(recoveredStore.get('first').subscription,'scope','deleted','recovered',false,[signal('new')])
  expect(recoveredPage).toMatchObject({advance:true})
  expect(counts(path)).toMatchObject({cursor:'recovered',issue:null,signals:3,ready:1,batches:1,hits:1})
  recoveredStore.close()
})

it('atomically rejects a Hook page that crosses quota and retries from the original cursor without duplicate hits', () => {
  const path = openPath()
  const initial = configure(path)
  const before = initial.store.inspectStorage()
  initial.store.close()

  const constrained = new ContextStore(path,before.bytes+before.pageSize)
  const rules = constrained.hooks.rules!
  const sub = constrained.get('first').subscription
  const events = Array.from({length:12},(_,index) => ({...signal('crossing-'+index),text:'x'.repeat(2048)}))
  const rejected = rules.page(sub,'scope',null,'page-1',false,events)
  expect(rejected).toMatchObject({advance:false,issue:expect.stringMatching(/quota/i)})
  expect(constrained.inspectStorage().bytes).toBe(before.bytes)
  expect(counts(path)).toMatchObject({cursor:null,signals:0,ready:0,batches:0,hits:0,issue:expect.stringMatching(/quota/i)})
  constrained.close()

  const recovered = new ContextStore(path)
  const recoveredRules = recovered.hooks.rules!
  const recoveredSub = recovered.get('first').subscription
  const accepted = recoveredRules.page(recoveredSub,'scope',null,'page-1',false,events)
  expect(accepted).toMatchObject({advance:true})
  expect(counts(path)).toMatchObject({cursor:'page-1',signals:12,ready:1,batches:1,hits:12,issue:null})

  const duplicate = recoveredRules.page(recoveredSub,'scope','page-1','page-2',false,events)
  expect(duplicate).toMatchObject({advance:true})
  expect(counts(path)).toMatchObject({cursor:'page-2',signals:12,ready:1,batches:1,hits:12,issue:null})
  recovered.close()
})

it('keeps only retractions on a mixed Hook page and lets an empty page catch up', () => {
  const path = openPath()
  const initial = configure(path)
  const before = initial.store.inspectStorage()
  initial.store.close()

  const constrained = new ContextStore(path,before.bytes+before.pageSize)
  const rules = constrained.hooks.rules!
  const sub = constrained.get('first').subscription
  const events = [signal('withdrawn',true), ...Array.from({length:11},(_,index) => ({...signal('blocked-'+index),text:'x'.repeat(2048)}))]
  const rejected = rules.page(sub,'scope',null,'mixed',false,events)
  expect(rejected).toMatchObject({advance:false,issue:expect.stringMatching(/quota/i)})
  expect(counts(path)).toMatchObject({cursor:null,signals:1,ready:0,batches:0,hits:0,issue:expect.stringMatching(/quota/i)})

  const empty = rules.page(sub,'scope',null,'empty-after-quota',false,[])
  expect(empty).toMatchObject({advance:true})
  expect(counts(path)).toMatchObject({cursor:'empty-after-quota',signals:1,ready:0,batches:0,hits:0,issue:null})
  constrained.close()
})

it('keeps the no-quota Hook path free of page-size probes', () => {
  const path = openPath()
  const {store,subscription} = configure(path)
  const prepared = vi.spyOn(DatabaseSync.prototype,'prepare')
  prepared.mockClear()
  store.hooks.rules!.page(subscription,'scope',null,'unlimited',false,[signal('unlimited')])
  expect(prepared.mock.calls.some(([sql]) => String(sql).includes('PRAGMA page_'))).toBe(false)
  prepared.mockRestore()
  store.close()
})

it('records the Hook epoch and exact input without changing batch storage during delivery', () => {
  const path = openPath()
  const initial = configure(path)
  initial.store.hooks.rules!.page(initial.subscription,'scope',null,'original',false,[signal('old')])
  initial.store.close()
  const database = new DatabaseSync(path)
  try { database.exec('DROP TABLE IF EXISTS hook_inputs') } finally { database.close() }
  const store = new ContextStore(path)
  const rules = store.hooks.rules!
  const reader = new DatabaseSync(path,{readOnly:true})
  try {
    const version = () => reader.prepare('PRAGMA schema_version').get()!.schema_version
    const before = version()
    const original = rules.ready(Date.now()+1)[0]!
    rules.page(initial.subscription,'scope','original','next',false,[signal('new')],'current')
    expect(rules.preparing(Date.now()+1)).toMatchObject([{id:original.id,inputEpoch:null}])
    const batch = rules.ready(Date.now()+1)[0]!
    expect(batch).toMatchObject({inputEpoch:'current',size:1})
    expect(rules.claim(batch)).toBe(true)
    const inputKey = {kind:'prompt' as const,agentSessionId:'agent',expectedRun:{runId:'original'},submissionId:batch.submission}
    expect(() => rules.beginSubmission(batch.id,{inputKey:{...inputKey,submissionId:'another'}},'wrong')).toThrow()
    expect(rules.submission(batch.id)).toBeUndefined()
    rules.beginSubmission(batch.id,{inputKey},'waiting')
    expect(() => rules.beginSubmission(batch.id,{inputKey:{...inputKey,expectedRun:{runId:'replacement'}}},'again')).toThrow()
    expect(version()).toBe(before)
    const columns = reader.prepare("SELECT name FROM pragma_table_info('hook_batches')").all().map(row=>row.name)
    expect(columns).not.toContain('inputEpoch')
    expect(columns).not.toContain('inputKey')
    store.close()
    const reopened = new ContextStore(path)
    try { expect(reopened.hooks.rules!.submission(batch.id)).toMatchObject({inputKey}) }
    finally { reopened.close() }
  } finally { reader.close(); if (!store.signal.aborted) store.close() }
})

it('keeps submitted-unknown receipts and control revocation independent of quota recovery', () => {
  const path = openPath()
  const {store,subscription} = configure(path)
  const rules = store.hooks.rules!
  rules.page(subscription,'scope',null,'ready',false,[signal('ready')])
  const batch = rules.ready(Date.now()+1)[0]!
  expect(rules.claim(batch)).toBe(true)
  rules.beginSubmission(batch.id,{inputKey:{kind:'prompt',agentSessionId:'agent-1',expectedRun:{runId:'run'},submissionId:batch.submission}},'submitted boundary')
  store.revoke('first')
  expect(rules.execution(batch.id)).toMatchObject({status:'unknown',agentSessionId:'agent-1',issue:'submitted boundary'})
  const db = new DatabaseSync(path,{readOnly:true})
  try {
    expect(db.prepare('SELECT status,due FROM hook_batches WHERE id=?').get(batch.id)).toMatchObject({status:'unknown',due:0})
    expect(db.prepare('SELECT count(*) AS n FROM context_ready').get()?.n).toBe(1)
  } finally {
    db.close()
    store.close()
  }
})

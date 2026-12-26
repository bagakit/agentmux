import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError, parseContextSignal, parseContextSource, type AutomationHookParamsMap,
  type AutomationHookResultMap, type AutomationHookRule,
  type ContextSource, type UserContextCaller, type UserContextChannel } from '@agentmux/core'
import { moteTargetKey } from './mote-main-observation.js'
import { sourceKey } from './context/human/sources.js'
import type { ContextMux } from './context/amux/index.js'
import type { ContextStore } from './context/store.js'
import type { ContextChanges } from './context/changes.js'
import { scopeKey } from './automation-hook-journal.js'
import { AutomationRules } from './automation-rules.js'

type Input = AutomationHookParamsMap['automation.intake']
type Result = AutomationHookResultMap['automation.intake']
type Policy = Required<Input>
type Position = { id:string; mote:string; body:string; since:number; started:number|null; cursor:string|null; checked:number|null; issue:string|null }
type Discovery = Awaited<ReturnType<NonNullable<UserContextChannel['discoverAutomation']>>>
const interval=60_000
const overlap=5*interval
const permission = ():never=>{ throw new AgentMuxError('Check discovery, account access and the original private Main.', 'CONTROL_PERMISSION_DENIED') }
const stale = ():never=>{ throw new AgentMuxError('Account discovery changed. Review the saved policy before retrying.', 'INVALID_CONTROL_REQUEST') }
const invalid = ():never=>{ throw new AgentMuxError('Account discovery unconfirmed. The original position was retained.', 'CONTROL_PROTOCOL_ERROR') }
const address = (input:Input,mote:string)=>JSON.stringify([moteTargetKey(input.target),mote,input.adapterId,input.accountId,input.event])
function asRule({event,policy}:Policy):AutomationHookRule {
  const direct=event==='direct'
  return {event,revision:0,triage:policy.triage,prompt:policy.prompt,destination:{kind:'mote'},
    debounceMs:direct?5000:0,maxWaitMs:direct?15000:1000}
}

// Access cannot depend on whether a timer happened to run. Context checks the
// expiration at the point of use, including on restart and while offline.
export const intakeSchema = `
  CREATE INDEX IF NOT EXISTS subscription_origin ON subscriptions(source);
  CREATE TABLE IF NOT EXISTS hook_intakes(
    id TEXT PRIMARY KEY,mote TEXT NOT NULL,body TEXT NOT NULL,since INTEGER NOT NULL,
    cursor TEXT,due INTEGER,checked INTEGER,started INTEGER,issue TEXT);
  CREATE INDEX IF NOT EXISTS hook_intake_due ON hook_intakes(due) WHERE due IS NOT NULL;
  CREATE TABLE IF NOT EXISTS hook_intake_sources(
    subscription TEXT PRIMARY KEY,owner TEXT NOT NULL,source TEXT NOT NULL,
    expires INTEGER,retired INTEGER NOT NULL DEFAULT 0,backfill INTEGER,generation INTEGER);
  CREATE INDEX IF NOT EXISTS intake_expiry ON hook_intake_sources(expires) WHERE expires IS NOT NULL;
  CREATE INDEX IF NOT EXISTS intake_backfill ON hook_intake_sources(backfill) WHERE backfill IS NOT NULL;
  CREATE INDEX IF NOT EXISTS intake_owner ON hook_intake_sources(owner,source);
  CREATE TABLE IF NOT EXISTS hook_intake_seen(
    owner TEXT NOT NULL,source TEXT NOT NULL,native TEXT NOT NULL,at INTEGER NOT NULL,
    PRIMARY KEY(owner,source,native));
  CREATE INDEX IF NOT EXISTS intake_progress ON hook_intake_seen(owner,at);`

export class IntakeStore {
  constructor(private readonly db:DatabaseSync, private readonly transaction:<T>(work:(db:DatabaseSync)=>T)=>T,
    private readonly changes:ContextChanges) {}

  result(input:Input,mote:string,supported:boolean):Result {
    const id=address(input,mote)
    const row=this.db.prepare('SELECT * FROM hook_intakes WHERE id=?').get(id) as Position|undefined
    const policy=row && (JSON.parse(row.body) as Policy).policy
    const active=this.db.prepare(`SELECT count(*) AS n FROM hook_intake_sources i JOIN subscriptions s ON s.id=i.subscription
      WHERE i.owner=? AND i.expires>? AND s.active=1`).get(id,Date.now())!.n
    const {adapterId,accountId,event}=input
    return {adapterId,accountId,event,supported,active:Number(active),...(policy && {policy}),
      ...(row?.checked!=null && {checkedAt:row.checked}),...(row?.issue && {issue:row.issue})}
  }

  set(input:Input,mote:string,supported:boolean,store:ContextStore) {
    const policy=input.policy
    if (!policy) return this.result(input,mote,supported)
    if (policy.enabled && !supported) permission()
    const id=address(input,mote)
    this.transaction(db=>{
      const current=this.result(input,mote,supported).policy
      if ((current?.revision ?? 0)!==policy.revision || !current && !policy.enabled) stale()
      const saved={...input,policy:{...policy,revision:policy.revision+1}}
      const now=Date.now()
      if (policy.enabled) store.hooks.installRules()
      // End only grants created by this exact policy. Personal collections
      // already selected by the user have a separate lifetime.
      db.prepare(`UPDATE hook_intake_sources SET expires=0 WHERE owner=? AND expires IS NOT NULL`).run(id)
      db.prepare('UPDATE hook_intake_sources SET backfill=NULL WHERE owner=? AND backfill IS NOT NULL').run(id)
      db.prepare(`INSERT OR REPLACE INTO hook_intakes(id,mote,body,since,due) VALUES(?,?,?,?,?)`)
        .run(id,mote,JSON.stringify(saved),now,policy.enabled?now:null)
    })
    return this.result(input,mote,supported)
  }

  isTemporary(id:string) {
    return !!this.db.prepare('SELECT 1 FROM hook_intake_sources WHERE subscription=?').get(id)
  }

  // A manual pause or revocation is distinct from a lease ending normally.
  // Never reinterpret a manual stop as an invitation to recreate this source.
  private permitsRetirement(id:string) {
    const row=this.db.prepare(`SELECT 1 FROM subscriptions s JOIN hook_intake_sources i ON i.subscription=s.id
      JOIN hook_rules r ON r.subscription=s.id JOIN hook_intakes q ON q.id=i.owner
      LEFT JOIN context_delivery d ON d.subscription=s.id
      WHERE s.id=? AND s.active=1 AND coalesce(d.receiving,1)=1
      AND r.event=json_extract(q.body,'$.event') AND json_extract(r.body,'$.triageEnabled')=1`).get(id)
    return !!row
  }

  active() {
    return !!this.db.prepare(`SELECT 1 FROM hook_intakes WHERE due IS NOT NULL
      UNION ALL SELECT 1 FROM hook_intake_sources WHERE expires IS NOT NULL
      UNION ALL SELECT 1 FROM hook_intake_sources WHERE backfill IS NOT NULL LIMIT 1`).get()
  }

  expire(store:ContextStore) {
    const rows=this.db.prepare(`SELECT subscription FROM hook_intake_sources WHERE expires<=? ORDER BY expires LIMIT 20`).all(Date.now())
    for (const row of rows) {
      const id=String(row.subscription)
      this.transaction(db=>{
        const active=db.prepare('SELECT active FROM subscriptions WHERE id=?').get(id)?.active
        const retired=active && this.permitsRetirement(id) ? 1 : 0
        if (active) store.withdraw(db,id)
        db.prepare(`UPDATE hook_intake_sources SET expires=NULL,retired=?,
          backfill=CASE WHEN ? THEN backfill ELSE NULL END WHERE subscription=?`).run(retired,retired,id)
      })
      this.changes.grant('subscription',id)
    }
  }

  due() {
    return this.db.prepare(`SELECT * FROM hook_intakes WHERE due<=? ORDER BY due LIMIT 4`).all(Date.now()) as Position[]
  }

  current(row:Position) {
    if (!this.db.prepare(`SELECT 1 FROM hook_intakes WHERE id=? AND body=? AND since=? AND cursor IS ? AND due IS NOT NULL`)
      .get(row.id,row.body,row.since,row.cursor)) stale()
  }

  failed(row:Position,error:unknown) {
    const reset=error instanceof AgentMuxError && error.code==='CONTEXT_CONTINUATION_INVALID'
    this.db.prepare(`UPDATE hook_intakes SET issue=?,due=?,cursor=CASE WHEN ? THEN NULL ELSE cursor END
      WHERE id=? AND body=? AND since=? AND cursor IS ? AND due IS NOT NULL`)
      .run('Discovery unconfirmed. Check account search access and the private Main. The original window will retry.',
        Date.now()+interval,Number(reset),row.id,row.body,row.since,row.cursor)
  }

  // One authoritative transaction covers admission, the first match and
  // movement of the discovery cursor. A crash cannot leave a half-open grant.
  accept(row:Position, page:Discovery, channel:UserContextChannel, store:ContextStore, started:number, epoch?:string) {
    const input:Policy=JSON.parse(row.body)
    const {target,policy,adapterId,accountId,event:kind}=input
    if (!Array.isArray(page.items) || page.items.length>50 || typeof page.more!=='boolean' ||
        (page.more ? !page.cursor || typeof page.cursor!=='string' || page.cursor===row.cursor : page.cursor!==null)) invalid()
    const now=Date.now(),self=channel.selfSenderId?.(accountId) ?? accountId
    const sources:ContextSource[]=[]
    this.transaction(db=>{
      this.current(row)
      const rules=new AutomationRules(db,work=>work(db),this.changes,store.runContextPage.bind(store))
      const items=page.items.map(item=>({event:parseContextSignal(item.event),source:parseContextSource(item.source)}))
      for (const {source,event} of items.sort((a,b)=>a.event.at-b.event.at)) {
        if (source.accountId!==accountId || source.adapterId!==adapterId || event.automationEvent!==kind ||
            (kind==='command')!==(event.senderId===self)) invalid()
        if (event.edited || event.deleted || (event.updatedAt ?? event.at)>event.at ||
            event.at<row.since || event.at>now || policy.triage.excludedSenderIds?.includes(event.senderId) ||
            kind==='command' && !policy.triage.shortcuts?.some(s=>s.key===event.automationKey)) continue
        const key=sourceKey(source)
        if (!db.prepare('INSERT OR IGNORE INTO hook_intake_seen VALUES(?,?,?,?)').run(row.id,key,event.id,event.at).changes) continue
        // A previous manual refusal, a different Mote, or an active rule wins.
        // An expired grant may be opened only on another fresh, distinct event.
        if (db.prepare(`SELECT 1 FROM subscriptions s LEFT JOIN hook_intake_sources i ON i.subscription=s.id
          WHERE s.source=? AND (i.retired IS NOT 1 OR s.target!=? OR s.mote!=?) LIMIT 1`)
          .get(key,moteTargetKey(target),row.mote)) continue
        const original=db.prepare(`SELECT generation FROM personal_sources WHERE source=?`).get(key)
        if (original && !db.prepare(`SELECT 1 FROM hook_intake_sources i JOIN subscriptions s ON s.id=i.subscription
          WHERE s.target=? AND s.mote=? AND i.source=? AND i.generation=? AND i.retired=1`)
          .get(moteTargetKey(target),row.mote,key,original.generation!)) continue
        const cursor=channel.openLiveWindow!(source,event.at)
        const subscriptionId='watch-'+randomUUID()
        const grant={subscriptionId,target,userId:'local' as const,source,scope:{read:'full' as const}}
        db.exec('SAVEPOINT intake_grant')
        store.insertGrant(db,grant,row.mote,cursor)
        const sub=store.get(subscriptionId).subscription
        rules.configure({subscriptionId,target,enabled:true,rule:asRule(input)},true,false)
        db.prepare('UPDATE hook_rules SET start=? WHERE subscription=?').run(event.at,subscriptionId)
        db.prepare('UPDATE hook_watches SET since=? WHERE subscription=?').run(event.at,subscriptionId)
        db.prepare(`INSERT INTO hook_intake_sources(subscription,owner,source,expires,backfill,generation)
          VALUES(?,?,?,?,?,?)`).run(subscriptionId,row.id,key,now+policy.triage.followUpMs,
            policy.mode!=='temporary' && !original ? now : null,original?.generation ?? null)
        const admission=rules.page(sub,scopeKey(target,row.mote),null,cursor,false,[event],epoch,self)
        if (!admission.advance) invalid()
        // A newer shared version can supersede a search hit while the
        // account page is in flight. Keep no access for an unmatched hit.
        const matched=db.prepare('SELECT 1 FROM hook_hits WHERE subscription=? LIMIT 1').get(subscriptionId)
        if (!matched) db.exec('ROLLBACK TO intake_grant')
        db.exec('RELEASE intake_grant')
        if (matched) sources.push(source)
      }
      // Only completed windows advance. Retain overlap to absorb search indexing lag.
      // Search freezes its upper bound at the first request. A long page
      // sequence or a restart must not move that bound to the completion time.
      const boundary=row.cursor ? row.started ?? row.since : started
      const since=page.more ? row.since : Math.max(row.since,boundary-overlap)
      db.prepare('UPDATE hook_intakes SET since=?,checked=?,started=?,cursor=?,due=?,issue=NULL WHERE id=?')
        .run(since,page.more?row.checked:now,page.more?boundary:null,page.cursor,now+(page.more?1000:interval),row.id)
      db.prepare('DELETE FROM hook_intake_seen WHERE owner=? AND at<?').run(row.id,since)
    })
    for (const source of sources) this.changes.publish({kind:'collection',source})
  }


  backfill() {
    return this.db.prepare(`SELECT i.subscription,i.source,i.generation,i.owner,q.body FROM hook_intake_sources i
      JOIN hook_intakes q ON q.id=i.owner WHERE i.backfill<=? ORDER BY i.backfill LIMIT 1`).get(Date.now()) as
      {subscription:string;source:string;generation:number|null;owner:string;body:string}|undefined
  }

  backfillCurrent(id:string,body:string) {
    const row=this.db.prepare(`SELECT i.retired FROM hook_intake_sources i JOIN hook_intakes q ON q.id=i.owner
      WHERE i.subscription=? AND i.backfill IS NOT NULL AND q.body=? AND q.due IS NOT NULL`).get(id,body)
    return !!row && (!!row.retired || this.permitsRetirement(id))
  }

  generation(source:string) {
    return this.db.prepare('SELECT generation FROM personal_sources WHERE source=?').get(source)?.generation as number|undefined
  }

  progress(id:string, next:number|null, generation?:number) {
    this.db.prepare('UPDATE hook_intake_sources SET backfill=?,generation=coalesce(?,generation) WHERE subscription=? AND backfill IS NOT NULL')
      .run(next,generation ?? null,id)
  }
}

/** Join the existing Hook scheduler. Each account has at most one discovery
 * page in flight, with a separate lane for one-time personal backfill. */
export class IntakeRunner {
  private readonly running=new Set<string>()
  constructor(private readonly store:ContextStore,private readonly owner:ContextMux,
    private readonly authorize:(target:Input['target'],caller:UserContextCaller)=>Promise<string>,
    private readonly stop:AbortSignal) {}

  private adapter(id:string) {
    try {
      const channel=this.owner.automationChannel(id)
      if (channel.discoverAutomation && channel.openLiveWindow) return channel
    } catch { /* A disconnected account can still turn its policy off. */ }
  }

  settings(input:Input,mote:string) {
    const channel=this.adapter(input.adapterId)
    const supported=!!channel?.automationEvents?.includes(input.event)
    if (input.policy?.enabled && input.policy.mode!=='temporary' && !channel?.capabilities?.includes('all-history'))
      return permission()
    return this.store.intake.set(input,mote,supported,this.store)
  }

  async validate(input:Input,caller:UserContextCaller) {
    if (!input.policy?.enabled) return
    const channel=this.adapter(input.adapterId)
    if (!channel || await channel.account(caller.signal,input.accountId)!==input.accountId) permission()
    await caller.assertCurrent()
  }

  tick(epoch:()=>Promise<string|undefined>) {
    const intake=this.store.intake
    if (!intake.active()) return
    intake.expire(this.store)
    const tasks:Promise<void>[]=[]
    const backfill=intake.backfill()
    if (backfill && !this.running.has('backfill')) {
      this.running.add('backfill')
      tasks.push(this.fill(intake,backfill).finally(()=>this.running.delete('backfill')))
    }
    for (const row of intake.due()) {
      if (this.running.has(row.id) || this.running.size>=4) continue
      this.running.add(row.id)
      tasks.push(this.discover(intake,row,epoch).finally(()=>this.running.delete(row.id)))
    }
    return Promise.all(tasks)
  }

  private async discover(intake:IntakeStore,row:Position,epoch:()=>Promise<string|undefined>) {
    const input:Policy=JSON.parse(row.body)
    const signal=AbortSignal.any([this.stop,AbortSignal.timeout(30000)])
    const check=async()=>{
      signal.throwIfAborted()
      if (await this.authorize(input.target,{signal,assertCurrent:async()=>signal.throwIfAborted()})!==row.mote) permission()
      signal.throwIfAborted()
      intake.current(row)
    }
    try {
      await check()
      const adapter=this.adapter(input.adapterId)
      if (!adapter?.discoverAutomation || !adapter.automationEvents?.includes(input.event)) return permission()
      const started=Date.now()
      const page=await adapter.discoverAutomation(input.accountId,[input.event],row.since,row.cursor,check,signal)
      const inputEpoch=page.items.length ? await epoch() : undefined
      await check()
      intake.accept(row,page,adapter,this.store,started,inputEpoch)
    } catch (error) {
      if (!this.stop.aborted) intake.failed(row,error)
    }
  }

  private async fill(intake:IntakeStore,job:NonNullable<ReturnType<IntakeStore['backfill']>>) {
    const {policy}=JSON.parse(job.body) as Policy
    const id=job.subscription
    const source=parseContextSource(JSON.parse(job.source))
    const signal=AbortSignal.any([this.stop,AbortSignal.timeout(60000)])
    const caller={signal,assertCurrent:async()=>{
      signal.throwIfAborted()
      if (!intake.backfillCurrent(id,job.body) || job.generation!==null && intake.generation(job.source)!==job.generation) stale()
    }}
    try {
      if (!policy.enabled || policy.mode==='temporary' || !intake.backfillCurrent(id,job.body)) return intake.progress(id,null)
      const previous=intake.generation(job.source)
      if (previous!==(job.generation ?? undefined)) return intake.progress(id,null)
      if (job.generation===null) {
        this.owner.addDiscoveredSource(source,policy.mode==='continuous')
        job.generation=intake.generation(job.source)!
        intake.progress(id,policy.mode==='continuous'?null:Date.now(),job.generation)
        if (policy.mode==='continuous') return
      }
      const saved=this.store.sources.info(source)
      if (!saved.enabled || saved.continuous || saved.retention!=='full') return intake.progress(id,null)
      const result=await this.owner.collectDiscoveredPage(source,saved.revision,caller)
      await caller.assertCurrent()
      intake.progress(id,result.more ? Date.now()+1000 : null)
    } catch {
      if (!this.stop.aborted) intake.progress(id,intake.backfillCurrent(id,job.body) ? Date.now()+interval : null)
    }
  }
}

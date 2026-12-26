import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError, parseContextSignal, type AutomationHookPreview, type ContextSignal, type ContextSubscription, type UserContextChannel } from '@agentmux/core'
import { sourceKey } from './context/human/sources.js'
import type { AutomationRules } from './automation-rules.js'

// Only opaque native evidence and positions. The original body stays in the
// shared signal store under its existing grant and version.
export const reactionSchema = `
  CREATE TABLE IF NOT EXISTS hook_reaction_watch (
    subscription TEXT PRIMARY KEY, generation INTEGER NOT NULL, since INTEGER NOT NULL,
    boundary INTEGER, pending TEXT, issue TEXT);
  CREATE TABLE IF NOT EXISTS hook_reaction_latest (
    subscription TEXT PRIMARY KEY REFERENCES hook_reaction_watch(subscription) ON DELETE CASCADE,
    revision INTEGER NOT NULL, at INTEGER NOT NULL, sequence INTEGER NOT NULL, key TEXT NOT NULL,
    reason TEXT NOT NULL, receiptId INTEGER) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS hook_reaction_withdrawn (
    subscription TEXT NOT NULL, action TEXT NOT NULL, seq INTEGER NOT NULL,
    PRIMARY KEY(subscription,action)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS hook_withdrawn_seq ON hook_reaction_withdrawn(subscription,seq);
  CREATE TABLE IF NOT EXISTS hook_reaction_actions (
    subscription TEXT NOT NULL, native TEXT NOT NULL, emoji TEXT NOT NULL, action TEXT NOT NULL,
    at INTEGER NOT NULL, generation INTEGER NOT NULL, batch INTEGER NOT NULL, seq INTEGER NOT NULL,
    PRIMARY KEY(subscription,native,emoji), UNIQUE(subscription,action));
  CREATE INDEX IF NOT EXISTS hook_action_batch ON hook_reaction_actions(batch);`

const inactive = 'Reaction shortcuts need continuous full collection on this source and an active subscription.'
const unavailable = 'Reaction check unconfirmed. Check this account and message permissions. The watch will retry.'
function denied(): never { throw new AgentMuxError(inactive, 'CONTROL_PERMISSION_DENIED') }
function retry(): never { throw new AgentMuxError(unavailable, 'CONTEXT_VERSION_UNCONFIRMED') }

export type ReactionDecision = Omit<NonNullable<AutomationHookPreview['latest']>,'execution'>
type Original = { seq: number; native: string }
type Window = { originals: Original[]; cursor: string | null; boundary: number | null }
type Pending = Window & { checkRecent?: 1 }
type Watch = { issue:string|null; id: string; generation: number; since: number; revision: number; boundary: number | null; pending: string | null }
type Evidence = Original & { action: string; at: number; emoji: string }

export class ReactionWatch {
  constructor(private readonly db: DatabaseSync) {}

  private source(subscription: string) {
    return this.db.prepare(`SELECT coalesce(t.period,p.generation) AS generation,t.since FROM subscriptions s
      JOIN personal_sources p USING(source) JOIN personal_checks c USING(source)
      LEFT JOIN personal_check_periods t ON t.source=p.source AND t.generation=p.generation
      WHERE s.id=? AND s.active=1 AND p.enabled=1 AND p.requires_confirmation=0 AND p.retention='full'`)
      .get(subscription) as {generation:number; since:number|null}|undefined
  }

  collecting(subscription:string) {
    return !!this.source(subscription)
  }

  begin(subscription: string, resume=false) {
    const source = this.source(subscription)
    if (!source) denied()
    this.db.prepare(`INSERT OR REPLACE INTO hook_reaction_watch(subscription,generation,since) VALUES(?,?,?)`)
      .run(subscription,source.generation,resume ? source.since ?? Date.now() : Date.now())
  }

  issue(subscription: string) {
    const source = this.source(subscription)
    if (!source) return inactive
    return this.db.prepare('SELECT issue FROM hook_reaction_watch WHERE subscription=? AND generation=?')
      .get(subscription,source.generation)?.issue as string | null | undefined
  }

  state(subscription: string): Watch | undefined {
    const row = this.db.prepare(`SELECT r.id,w.generation,w.since,w.boundary,w.pending,w.issue,
      json_extract(r.body,'$.revision') AS revision FROM hook_reaction_watch w
      JOIN hook_rules r USING(subscription) WHERE w.subscription=? AND r.event='reaction'
      AND json_extract(r.body,'$.triageEnabled')=1`).get(subscription) as Watch | undefined
    if (row && row.generation === this.source(subscription)?.generation) return row
  }

  // Consume one bounded page per turn. Revisit recent traffic while rotating
  // over older, already shared originals. Never promote personal-only history.
  window(source: string, watch: Watch): Window {
    if (watch.pending) return JSON.parse(watch.pending)
    const page = (before: number, size: number) => this.db.prepare(`SELECT seq,native FROM signals
      WHERE source=? AND seq<? ORDER BY seq DESC LIMIT ?`).all(source,before,size) as Original[]
    const recent = page(Number.MAX_SAFE_INTEGER,10)
    const boundary = Math.min(watch.boundary ?? Infinity, recent.at(-1)?.seq ?? 0)
    const older = recent.length === 10 ? page(boundary,10) : []
    const visible = this.db.prepare(`SELECT 1 FROM signals WHERE seq=? AND source=?
      AND json_extract(data,'$.deleted') IS NULL AND json_extract(data,'$.retained') IS NULL`)
    return { originals:[...recent,...older].filter(row=>visible.get(row.seq,source)),
      cursor:null, boundary:older.length === 10 ? older[9]!.seq : null }
  }

  save(subscription:string, page: Window, cursor: string | null, warning=false) {
    const pending = cursor ? JSON.stringify({...page,cursor}) : null
    this.db.prepare(`UPDATE hook_reaction_watch SET boundary=$boundary,pending=$pending,issue=$issue WHERE subscription=$id
      AND (boundary IS NOT $boundary OR pending IS NOT $pending OR issue IS NOT $issue)`)
      .run({ $boundary:page.boundary, $pending:pending, $issue:warning ? unavailable : null,$id:subscription })
  }

  // Give a failed continuation one recent turn, then resume the exact
  // original page even if the recent turn reports an error.
  resume(subscription:string, watch:Watch) {
    if (!this.same(subscription,watch)) denied()
    this.db.prepare("UPDATE hook_reaction_watch SET pending=json_remove(pending,'$.checkRecent') WHERE subscription=?").run(subscription)
  }

  fail(subscription: string, watch: Watch, reset: boolean) {
    if (!this.same(subscription,watch) || watch.issue===unavailable && !reset && !watch.pending) return false
    this.db.prepare(`UPDATE hook_reaction_watch SET issue=?, pending=CASE WHEN ? THEN NULL ELSE json_set(pending,'$.checkRecent',1) END
      WHERE subscription=?`).run(unavailable,Number(reset),subscription)
    return watch.issue!==unavailable
  }

  same(subscription:string, watch:Watch) {
    const row = this.state(subscription)
    return row && row.id === watch.id && row.revision === watch.revision && row.generation === watch.generation &&
      row.since === watch.since && row.pending === watch.pending && row.boundary === watch.boundary
  }

  // One current diagnostic per watch. Never turn a repeated scan into an
  // unbounded activity log, or let an older page displace a newer action.
  remember(subscription:string, decision:ReactionDecision) {
    const {at,revision,sequence,key,reason,receiptId}=decision
    return !!this.db.prepare(`INSERT INTO hook_reaction_latest VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(subscription) DO UPDATE SET revision=excluded.revision,at=excluded.at,sequence=excluded.sequence,
        key=excluded.key,reason=excluded.reason,receiptId=excluded.receiptId
      WHERE revision!=excluded.revision OR (excluded.at,excluded.sequence,excluded.key)>(at,sequence,key)
        OR (excluded.at,excluded.sequence,excluded.key)=(at,sequence,key)
          AND (reason!=excluded.reason OR receiptId IS NOT excluded.receiptId)`)
      .run(subscription,revision,at,sequence,key,reason,receiptId??null).changes
  }

  latest(subscription:string, watch:Watch):ReactionDecision|undefined {
    const row=this.db.prepare('SELECT revision,at,sequence,key,reason,receiptId FROM hook_reaction_latest WHERE subscription=? AND revision=?')
      .get(subscription,watch.revision)
    if (!row) return
    const {receiptId,...decision}=row
    if (receiptId && !this.db.prepare('SELECT 1 FROM hook_hits WHERE subscription=? AND batch=? AND seq=?')
      .get(subscription,receiptId,decision.sequence!)) return {...decision,reason:'withdrawn'} as ReactionDecision
    return {...decision,...(receiptId && {receiptId})} as ReactionDecision
  }

  original(sub:ContextSubscription, rule:string, event:ContextSignal, seq:number) {
    const watch = this.state(sub.subscriptionId)
    if (!watch || watch.id!==rule || !event.parentId || !event.automationKey) return
    if (event.at < watch.since) return {reason:'before-start' as const}
    const original = this.db.prepare(`SELECT json_extract(data,'$.threadId') AS threadId FROM signals WHERE source=? AND seq=? AND native=?
      AND json_extract(data,'$.at')<=? AND coalesce(json_extract(data,'$.updatedAt'),0)<=?
      AND json_extract(data,'$.deleted') IS NULL AND json_extract(data,'$.retained') IS NULL`)
      .get(sourceKey(sub.source),seq,event.parentId,event.at,event.at)
    if (!original) return
    if (this.db.prepare('SELECT 1 FROM hook_reaction_withdrawn WHERE subscription=? AND action=?')
      .get(sub.subscriptionId,event.id)) return {reason:'withdrawn' as const}
    const seen=this.db.prepare(`SELECT batch,seq FROM hook_reaction_actions
      WHERE subscription=? AND native=? AND emoji=? UNION ALL
      SELECT batch,seq FROM hook_reaction_actions WHERE subscription=? AND action=? LIMIT 1`)
      .get(sub.subscriptionId,event.parentId,event.automationKey,sub.subscriptionId,event.id)
    if (seen) return {reason:'duplicate' as const,receiptId:Number(seen.batch),sequence:Number(seen.seq)}
    return typeof original.threadId === 'string' ? {...event,threadId:original.threadId} : event
  }

  record(sub:ContextSubscription,rule:string,event:ContextSignal,seq:number,batch:number) {
    const watch = this.state(sub.subscriptionId)
    if (!watch || watch.id !== rule) denied()
    this.db.prepare(`INSERT INTO hook_reaction_actions VALUES(?,?,?,?,?,?,?,?)`)
      .run(sub.subscriptionId,event.parentId!,event.automationKey!,event.id,event.at,watch.generation,batch,seq)
  }

  covers(subscription:string, root:number) {
    const watch = this.state(subscription)
    return !!watch && !!this.db.prepare(`SELECT 1 FROM hook_reaction_actions a
      JOIN subscriptions g ON g.id=a.subscription
      JOIN signals s ON s.seq=a.seq AND s.source=g.source AND s.native=a.native
      WHERE a.batch=? AND a.subscription=? AND a.generation=?
        AND json_extract(s.data,'$.deleted') IS NULL AND json_extract(s.data,'$.retained') IS NULL LIMIT 1`).get(root,subscription,watch.generation)
  }

  checkEnabled(subscription:string,batch:number) {
    const watch = this.state(subscription)
    if (!watch || this.db.prepare(`SELECT 1 FROM hook_reaction_actions WHERE batch=? AND generation!=?`)
      .get(batch,watch.generation)) denied()
  }

  // Only closed, unsubmitted batches can change membership. Preserve the native
  // action ID even when its message becomes eligible for a new reaction.
  withdraw(subscription:string,batch:number,items:Evidence[]) {
    this.checkEnabled(subscription,batch)
    if (!this.db.prepare("SELECT 1 FROM hook_batches WHERE id=? AND status='unknown' AND due<0").get(batch)) denied()
    const forget=this.db.prepare('DELETE FROM hook_reaction_actions WHERE subscription=? AND batch=? AND action=?')
    const retired=this.db.prepare('INSERT INTO hook_reaction_withdrawn VALUES(?,?,?)')
    const hit=this.db.prepare('DELETE FROM hook_hits WHERE subscription=? AND batch=? AND seq=?')
    for (const item of items) {
      if (!forget.run(subscription,batch,item.action).changes) denied()
      retired.run(subscription,item.action,item.seq)
      hit.run(subscription,batch,item.seq)
    }
  }

  evidence(subscription:string,batch:number) {
    this.checkEnabled(subscription,batch)
    // Keep the action for deduplication after an edit, but never resolve a retired version.
    return this.db.prepare(`SELECT a.native,a.seq,a.emoji,a.action,a.at FROM hook_reaction_actions a
      JOIN subscriptions g ON g.id=a.subscription
      JOIN signals s ON s.seq=a.seq AND s.source=g.source AND s.native=a.native
      WHERE a.subscription=? AND a.batch=? ORDER BY a.seq`).all(subscription,batch) as Evidence[]
  }
}

async function read(adapter:UserContextChannel, sub:ContextSubscription, originals:Original[],
  cursor:string | null, check:()=>Promise<void>, signal:AbortSignal) {
  if (!adapter.reactionEvents || !adapter.automationEvents?.includes('reaction')) return retry()
  const actor = adapter.selfSenderId?.(sub.source.accountId) ?? sub.source.accountId
  const ids = originals.map(item=>item.native)
  await check()
  const result = await adapter.reactionEvents({...sub.source},ids,cursor,check,signal)
  await check()
  if (!Array.isArray(result.events) || result.events.length>50 || typeof result.more!=='boolean' ||
      (result.more ? !result.cursor || typeof result.cursor!=='string' || cursor===result.cursor : result.cursor!==null)) retry()
  const events = result.events.map(parseContextSignal)
  if (events.some(e=>e.automationEvent!=='reaction'||e.senderId!==actor||!ids.includes(e.parentId!))) retry()
  return { events, actor, cursor: result.cursor,warning:!!result.automationWarning }
}

export async function collectReactions(adapter:UserContextChannel,rules:AutomationRules,sub:ContextSubscription,
  scope:string,grant:()=>Promise<unknown>,stop:AbortSignal,epoch:()=>Promise<string | undefined>) {
  const id=sub.subscriptionId
  if (!rules.enabledEvents(id).includes('reaction')) return
  const watcher=rules.reactions
  let current=watcher.state(id)
  const rebound=!current
  if (!current) {
    // If automatic collection was deliberately switched off and back on,
    // advance the start to this new authorization. Never act across the gap.
    try { watcher.begin(id,true) } catch { return }
    current=watcher.state(id)
    if (!current) return
  }
  const watch=current
  const recent=!!watch.pending && (JSON.parse(watch.pending) as Pending).checkRecent===1
  const signal=AbortSignal.any([stop,AbortSignal.timeout(15000)])
  const check=async()=>{
    await grant()
    signal.throwIfAborted()
    if (!watcher.same(id,watch)) denied()
  }
  try {
    const page=watcher.window(sourceKey(sub.source),recent?{...watch,pending:null}:watch)
    if (!page.originals.length) {
      if (recent) return watcher.resume(id,watch)
      watcher.save(id,page,null)
      rules.reactionChanges(sub,rebound || !!watch.issue)
      return
    }
    const {events,cursor,actor,warning}=await read(adapter,sub,page.originals,page.cursor,check,signal)
    const inputEpoch=events.length ? await epoch() : undefined
    await check()
    let matched=false,latest:ReactionDecision|undefined
    rules.transaction(()=>{
      if (!watcher.same(id,watch)) denied()
      for (const event of events) {
        const sequence=page.originals.find(row=>row.native===event.parentId)!.seq
        const decision=rules.applyReaction(sub,scope,watch.id,event,sequence,inputEpoch,actor)
        if (!decision) continue
        if (decision.reason==='matched') matched=true
        if (!latest || decision.at>latest.at || decision.at===latest.at &&
          (decision.sequence>latest.sequence || decision.sequence===latest.sequence && decision.key>latest.key)) latest=decision
      }
      if (recent) watcher.resume(id,watch)
      else watcher.save(id,page,cursor,warning)
    })
    // Diagnostics cannot veto or replay a committed batch.
    let changed=false
    if (latest) {
      try { changed=watcher.remember(id,latest) }
      catch { /* The original receipt and its deduplication evidence stay authoritative. */ }
    }
    rules.reactionChanges(sub,rebound || changed || !recent && !!watch.issue!==warning,matched)
  } catch (error) {
    if (recent) {
      if (!stop.aborted && watcher.same(id,watch)) watcher.resume(id,watch)
      return
    }
    if (!stop.aborted && watcher.fail(id,watch,error instanceof AgentMuxError && error.code==='CONTEXT_CONTINUATION_INVALID'))
      rules.reactionChanges(sub,true)
  }
}

// A missing action on an incomplete page is unknown. Only exhaustion confirms
// removal. The caller separately verifies the exact source message version.
export async function recheckReactions(adapter:UserContextChannel,rules:AutomationRules,sub:ContextSubscription,
  batch:number,grant:()=>Promise<void>,stop:AbortSignal) {
  const signal=AbortSignal.any([stop,AbortSignal.timeout(30000)])
  const check=async()=>{
    await grant()
    signal.throwIfAborted()
    rules.reactions.checkEnabled(sub.subscriptionId,batch)
  }
  const evidence=rules.reactions.evidence(sub.subscriptionId,batch)
  const removed:Evidence[]=[]
  for (const original of evidence) {
    let cursor:string|null=null
    for (;;) {
      const page=await read(adapter,sub,[original],cursor,check,signal)
      if (page.events.some(e=>e.id===original.action && e.at===original.at && e.automationKey===original.emoji)) break
      if (page.warning) return retry()
      if (!page.cursor) { removed.push(original); break }
      cursor=page.cursor
    }
  }
  if (removed.length) {
    await check()
    rules.transaction(()=>rules.reactions.withdraw(sub.subscriptionId,batch,removed))
    if (removed.length===evidence.length) return denied()
  }
}

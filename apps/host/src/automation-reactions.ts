import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError, parseContextSignal, type ContextSignal, type ContextSubscription, type UserContextChannel } from '@agentmux/core'
import { sourceKey } from './context/human/sources.js'
import type { AutomationRules } from './automation-rules.js'

// Only opaque native evidence and positions. The original body stays in the
// shared signal store under its existing grant and version.
export const reactionSchema = `
  CREATE TABLE IF NOT EXISTS hook_reaction_watch (
    subscription TEXT PRIMARY KEY, generation INTEGER NOT NULL, since INTEGER NOT NULL,
    boundary INTEGER, pending TEXT, issue TEXT);
  CREATE TABLE IF NOT EXISTS hook_reaction_actions (
    subscription TEXT NOT NULL, native TEXT NOT NULL, emoji TEXT NOT NULL, action TEXT NOT NULL,
    at INTEGER NOT NULL, generation INTEGER NOT NULL, batch INTEGER NOT NULL, seq INTEGER NOT NULL,
    PRIMARY KEY(subscription,native,emoji), UNIQUE(subscription,action));
  CREATE INDEX IF NOT EXISTS hook_action_batch ON hook_reaction_actions(batch);`

const inactive = 'Reaction shortcuts need continuous full collection on this source and an active subscription.'
const unavailable = 'Reaction check unconfirmed. Check this account and message permissions. The watch will retry.'
function denied(): never { throw new AgentMuxError(inactive, 'CONTROL_PERMISSION_DENIED') }
function retry(): never { throw new AgentMuxError(unavailable, 'CONTEXT_VERSION_UNCONFIRMED') }

type Original = { seq: number; native: string }
type Window = { originals: Original[]; cursor: string | null; boundary: number | null }
type Watch = { id: string; generation: number; since: number; revision: number; boundary: number | null; pending: string | null }
type Evidence = Original & { action: string; at: number; emoji: string }

export class ReactionWatch {
  constructor(private readonly db: DatabaseSync) {}

  private source(subscription: string) {
    return this.db.prepare(`SELECT p.generation FROM subscriptions s
      JOIN personal_sources p USING(source) JOIN personal_checks c USING(source)
      WHERE s.id=? AND s.active=1 AND p.enabled=1 AND p.requires_confirmation=0 AND p.retention='full'`)
      .get(subscription)?.generation
  }

  begin(subscription: string) {
    const generation = this.source(subscription)
    if (!generation) denied()
    this.db.prepare(`INSERT OR REPLACE INTO hook_reaction_watch(subscription,generation,since) VALUES(?,?,?)`)
      .run(subscription,generation,Date.now())
  }

  issue(subscription: string) {
    if (!this.source(subscription)) return inactive
    return this.db.prepare('SELECT issue FROM hook_reaction_watch WHERE subscription=?').get(subscription)?.issue as string | null
  }

  state(subscription: string): Watch | undefined {
    const row = this.db.prepare(`SELECT r.id,w.generation,w.since,w.boundary,w.pending,
      json_extract(r.body,'$.revision') AS revision FROM hook_reaction_watch w
      JOIN hook_rules r USING(subscription) WHERE w.subscription=? AND r.event='reaction'
      AND json_extract(r.body,'$.triageEnabled')=1`).get(subscription) as Watch | undefined
    if (row && row.generation === this.source(subscription)) return row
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
    this.db.prepare(`UPDATE hook_reaction_watch SET boundary=?,pending=?,issue=? WHERE subscription=?`)
      .run(page.boundary,pending,warning ? unavailable : null,subscription)
  }

  fail(subscription: string, watch: Watch, reset: boolean) {
    if (!this.same(subscription,watch)) return
    this.db.prepare(`UPDATE hook_reaction_watch SET issue=?, pending=CASE WHEN ? THEN NULL ELSE pending END
      WHERE subscription=?`).run(unavailable,Number(reset),subscription)
  }

  same(subscription:string, watch:Watch) {
    const row = this.state(subscription)
    return row && row.id === watch.id && row.revision === watch.revision && row.generation === watch.generation &&
      row.since === watch.since && row.pending === watch.pending && row.boundary === watch.boundary
  }

  eligible(sub:ContextSubscription, rule:string, event:ContextSignal, seq:number) {
    const watch = this.state(sub.subscriptionId)
    if (!watch || watch.id!==rule || event.at < watch.since || !event.parentId || !event.automationKey) return false
    const original = this.db.prepare(`SELECT 1 FROM signals WHERE source=? AND seq=? AND native=?
      AND json_extract(data,'$.at')<=? AND coalesce(json_extract(data,'$.updatedAt'),0)<=?
      AND json_extract(data,'$.deleted') IS NULL AND json_extract(data,'$.retained') IS NULL`)
      .get(sourceKey(sub.source),seq,event.parentId,event.at,event.at)
    return !!original && !this.db.prepare(`SELECT 1 FROM hook_reaction_actions
      WHERE subscription=? AND native=? AND emoji=? UNION ALL
      SELECT 1 FROM hook_reaction_actions WHERE subscription=? AND action=? LIMIT 1`)
      .get(sub.subscriptionId,event.parentId,event.automationKey,sub.subscriptionId,event.id)
  }

  record(sub:ContextSubscription,rule:string,event:ContextSignal,seq:number,batch:number) {
    const watch = this.state(sub.subscriptionId)
    if (!watch || watch.id !== rule) denied()
    this.db.prepare(`INSERT INTO hook_reaction_actions VALUES(?,?,?,?,?,?,?,?)`)
      .run(sub.subscriptionId,event.parentId!,event.automationKey!,event.id,event.at,watch.generation,batch,seq)
  }

  checkEnabled(subscription:string,batch:number) {
    const watch = this.state(subscription)
    if (!watch || this.db.prepare(`SELECT 1 FROM hook_reaction_actions WHERE batch=? AND generation!=?`)
      .get(batch,watch.generation)) denied()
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
  const watch=watcher.state(id)
  if (!watch) {
    // If automatic collection was deliberately switched off and back on,
    // advance the start to this new authorization. Never act across the gap.
    try { watcher.begin(id) } catch { /* This rule alone stays unavailable. */ }
    return
  }
  const signal=AbortSignal.any([stop,AbortSignal.timeout(15000)])
  const check=async()=>{
    await grant()
    signal.throwIfAborted()
    if (!watcher.same(id,watch)) denied()
  }
  try {
    const page=watcher.window(sourceKey(sub.source),watch)
    if (!page.originals.length) { watcher.save(id,page,null); return }
    const {events,cursor,actor,warning}=await read(adapter,sub,page.originals,page.cursor,check,signal)
    const inputEpoch=events.length ? await epoch() : undefined
    await check()
    rules.transaction(()=>{
      if (!watcher.same(id,watch)) denied()
      for (const event of events) {
        const sequence=page.originals.find(row=>row.native===event.parentId)!.seq
        rules.applyReaction(sub,scope,watch.id,event,sequence,inputEpoch,actor)
      }
      watcher.save(id,page,cursor,warning)
    })
  } catch (error) {
    if (!stop.aborted) watcher.fail(id,watch,error instanceof AgentMuxError && error.code==='CONTEXT_CONTINUATION_INVALID')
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
  for (const original of rules.reactions.evidence(sub.subscriptionId,batch)) {
    let cursor:string|null=null
    for (;;) {
      const page=await read(adapter,sub,[original],cursor,check,signal)
      if (page.events.some(e=>e.id===original.action && e.at===original.at && e.automationKey===original.emoji)) break
      if (page.warning) return retry()
      if (!page.cursor) return denied()
      cursor=page.cursor
    }
  }
}

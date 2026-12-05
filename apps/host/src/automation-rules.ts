import { randomUUID } from 'node:crypto'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { AgentMuxError, parseAutomationConversationTarget, type AutomationHook, type AutomationHookExecution, type AutomationHookParamsMap,
  type AutomationHookRule, type ContextSignal, type ContextSubscription, type DelegatedHookObservation } from '@agentmux/core'
import { moteScheduleInputOperationId } from '@agentmux/core/schedule-rpc'
import { appendSignals } from './context/human/signals.js'
import { sourceKey } from './context/human/sources.js'

type Settings = AutomationHookParamsMap['automation.hook']
type Rule = AutomationHookRule & { enabled:boolean }
// A Host predating conversation destinations reads only enabled. It must never
// interpret a missing thread policy as permission to start a new Thread.
function encodeRule({ enabled, ...fields }: Rule) {
  return JSON.stringify(fields.destination || fields.thread === 'per-occurrence'
    ? { ...fields, conversationEnabled:enabled } : { ...fields, enabled })
}
function decodeRule(body: string): Rule {
  const { conversationEnabled, ...rule } = JSON.parse(body)
  return conversationEnabled === undefined ? rule : { ...rule, enabled:conversationEnabled }
}
type Row = { id:string; subscription:string; event:Rule['event']; body:string; start:number; managed:number }
type Batch = { id:number; at:number; schedule:string; submission:string; subscription:string; revision:number; event:Rule['event']; status:AutomationHookExecution['status']; size:number }
const denied = (): never => { throw new AgentMuxError('Check the original live grant, delegation and adapter.', 'CONTROL_PERMISSION_DENIED') }
const conflict = (): never => { throw new AgentMuxError('Read the current event rules before editing this revision.', 'INVALID_CONTROL_REQUEST') }

// Every delegation permits count-only Threads. Sending to the private Main and
// reading matches in a dedicated Thread are separate choices, never additive.
function permits(rule:AutomationHookRule, scope:DelegatedHookObservation | null | undefined) {
  if (rule.destination) return rule.destination.kind === 'mote' && scope === 'main'
  if (!rule.access) return true
  return rule.thread === 'reuse' && (scope === 'around' || scope === 'hits' && rule.access === 'hits')
}

// Only executable rules create watches. A separate live cursor prevents browsing,
// review, heartbeat sync or personal range imports from consuming a trigger.
export const ruleSchema = `
  CREATE TABLE IF NOT EXISTS hook_delegates (subscription TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS hook_observation (
    subscription TEXT PRIMARY KEY REFERENCES hook_delegates(subscription) ON DELETE CASCADE,
    scope TEXT NOT NULL CHECK(scope IN ('main','hits','around')));
  CREATE TABLE IF NOT EXISTS hook_rules (id TEXT PRIMARY KEY, subscription TEXT NOT NULL, event TEXT NOT NULL,
    body TEXT NOT NULL, start INTEGER NOT NULL, managed INTEGER NOT NULL, UNIQUE(subscription,event));
  CREATE TABLE IF NOT EXISTS hook_watches (subscription TEXT PRIMARY KEY, since INTEGER NOT NULL, cursor TEXT, more INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL, issue TEXT);
  CREATE INDEX IF NOT EXISTS hook_next ON hook_watches(due);
  CREATE TABLE IF NOT EXISTS hook_batches (id INTEGER PRIMARY KEY REFERENCES context_ready(id), rule TEXT NOT NULL,
    event TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL, due INTEGER NOT NULL, size INTEGER NOT NULL,
    threadId TEXT, agentSessionId TEXT, issue TEXT);
  CREATE INDEX IF NOT EXISTS hook_due ON hook_batches(status,due);
  CREATE INDEX IF NOT EXISTS hook_preparing ON hook_batches(rule) WHERE status='unknown' AND due<0;
  CREATE UNIQUE INDEX IF NOT EXISTS hook_open ON hook_batches(rule) WHERE status='pending';
  CREATE TABLE IF NOT EXISTS hook_hits (subscription TEXT NOT NULL, seq INTEGER NOT NULL, batch INTEGER NOT NULL,
    PRIMARY KEY(subscription,seq));
  CREATE INDEX IF NOT EXISTS hook_members ON hook_hits(batch,seq);`

export class AutomationRules {
  constructor(private readonly db: DatabaseSync,
    private readonly transaction: <T>(work: (db: DatabaseSync) => T) => T) {}

  // A page can include grants from before observation existed. Inspecting them
  // must neither migrate the database nor infer a scope from saved rules.
  private grantQuery?: StatementSync
  private grant(subscription:string) {
    if (!this.grantQuery) {
      const scoped = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hook_observation'").get()
      this.grantQuery = this.db.prepare(scoped
        ? 'SELECT scope FROM hook_delegates LEFT JOIN hook_observation USING(subscription) WHERE subscription=?'
        : 'SELECT NULL AS scope FROM hook_delegates WHERE subscription=?')
    }
    return this.grantQuery.get(subscription) as { scope:DelegatedHookObservation | null } | undefined
  }

  private rows(subscription: string) {
    return this.db.prepare('SELECT * FROM hook_rules WHERE subscription=?').all(subscription) as Row[]
  }

  describe(subscription:string, executable:boolean, agent=false): Partial<AutomationHook> {
    const grant = this.grant(subscription)
    if (agent && !grant) return {}
    const issue = this.db.prepare('SELECT issue FROM hook_watches WHERE subscription=?').get(subscription)?.issue
    const rules = this.rows(subscription).map(row => {
      const rule = decodeRule(row.body)
      return { ...rule, ...(row.managed && (rule.access || rule.destination) && { managedByMain:true as const }),
        ...(rule.enabled && issue && { issue:String(issue) }) }
    })
    return executable || grant || rules.length ? { executable, delegated:!!grant, rules,
      ...(grant?.scope && {delegatedObservation:grant.scope}) } : {}
  }

  private cancel(id:string) {
    // Prefer hook_preparing by rule over walking the scheduler's global due range.
    this.db.prepare(`UPDATE hook_batches SET status='cancelled'
      WHERE rule=? AND (status='pending' OR (status='unknown' AND likely(due<0)))`).run(id)
  }

  /** Keep prompts and original receipts. Never replay a pending batch from a prior delivery period. */
  delivery(subscription:string, receiving:boolean) {
    const now = Date.now()
    let enabled = false
    for (const row of this.rows(subscription)) {
      const saved = decodeRule(row.body)
      if (!saved.enabled) continue
      enabled = true
      this.cancel(row.id)
      this.db.prepare('UPDATE hook_rules SET body=?,start=? WHERE id=?')
        .run(encodeRule({...saved,revision:saved.revision+1}),now,row.id)
    }
    this.db.prepare('DELETE FROM hook_watches WHERE subscription=?').run(subscription)
    if (receiving && enabled)
      this.db.prepare('INSERT INTO hook_watches(subscription,since,due) VALUES (?,?,0)').run(subscription,now)
  }

  revoke(subscription:string) {
    for (const row of this.rows(subscription)) this.cancel(row.id)
    this.db.prepare('DELETE FROM hook_delegates WHERE subscription=?').run(subscription)
    this.db.prepare('DELETE FROM hook_watches WHERE subscription=?').run(subscription)
    this.db.prepare('DELETE FROM hook_rules WHERE subscription=?').run(subscription)
  }

  configure({subscriptionId: sub,rule,enabled,delegated,delegatedObservation}:Settings, executable:boolean, agent:boolean, receiving=true) {
    const db = this.db, now = Date.now()
    if (agent) {
      const grant = this.grant(sub)
      if (delegated !== undefined || !rule || !grant || !permits(rule,grant.scope)) denied()
    }
    // Older databases remain read-only on inspection. Add the optional snapshot
    // at the first explicit destination write, in the same settings transaction.
    if (rule?.destination && !db.prepare("SELECT 1 FROM pragma_table_info('hook_batches') WHERE name='destination'").get())
      db.exec('ALTER TABLE hook_batches ADD COLUMN destination TEXT')
    if (delegated !== undefined) {
      if (delegated && !executable) denied()
      // Replace the whole grant. Its optional scope cascades on revoke, even
      // when a previous Host removes the original count-only delegation.
      db.prepare('DELETE FROM hook_delegates WHERE subscription=?').run(sub)
      if (delegated) {
        db.prepare('INSERT INTO hook_delegates VALUES (?)').run(sub)
        if (delegatedObservation) db.prepare('INSERT INTO hook_observation VALUES (?,?)').run(sub,delegatedObservation)
      }
      for (const row of this.rows(sub)) {
        if (!row.managed) continue
        const saved = decodeRule(row.body)
        if (!saved.enabled || delegated && permits(saved,delegatedObservation)) continue
        this.cancel(row.id)
        db.prepare('UPDATE hook_rules SET body=? WHERE id=?').run(encodeRule({...saved,enabled:false,revision:saved.revision+1}),row.id)
      }
    }
    if (rule) {
      if (enabled && !executable) denied()
      const previous = this.rows(sub).find(r => r.event === rule.event)
      const saved = previous && decodeRule(previous.body)
      const revision = saved?.revision ?? 0
      if (revision !== rule.revision || (!previous && !enabled)) conflict()
      // A full replacement also changes any omitted user-only settings.
      if (agent && !previous?.managed && (saved?.access || saved?.destination)) denied()
      // A change of disclosure scope must not expose old dedicated history to a new prompt owner.
      const separate = saved && saved.access !== rule.access
      if (previous) {
        this.cancel(previous.id)
        if (separate) db.prepare('DELETE FROM hook_rules WHERE id=?').run(previous.id)
      }
      const id = previous && !separate ? previous.id : 'hook-' + randomUUID()
      db.prepare(`INSERT INTO hook_rules VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        body=excluded.body,start=excluded.start,managed=excluded.managed`)
        .run(id,sub,rule.event,encodeRule({...rule,revision:revision+1,enabled}),now,Number(agent))
    }
    if (receiving && this.rows(sub).some(row => decodeRule(row.body).enabled))
      db.prepare('INSERT OR IGNORE INTO hook_watches(subscription,since,due) VALUES (?,?,0)').run(sub,now)
    else db.prepare('DELETE FROM hook_watches WHERE subscription=?').run(sub)
  }

  active() { return !!this.db.prepare('SELECT 1 FROM hook_watches LIMIT 1').get() }

  // Keep unsubmitted preparations in one indexed range. -1 is the initial
  // preparation, -time is a delayed check. Zero stays receipt-only.
  preparing(now:number) {
    return this.db.prepare(`SELECT r.id,r.at,r.schedule,r.submission,r.subscription,b.revision,b.event,b.status,b.size
      FROM hook_batches b JOIN context_ready r USING(id) WHERE b.status='unknown' AND b.due BETWEEN ? AND -1 LIMIT 8`).all(-now) as Batch[]
  }

  // A claim freezes the batch. Reschedule only the preparation, never merge
  // later arrivals into it. Zero is the durable, one-way submission boundary.
  settlePreparation(id:number, revoked:boolean) {
    this.db.prepare(`UPDATE hook_batches SET status=?,due=?,issue=? WHERE id=? AND status='unknown' AND due<0`)
      .run(revoked?'cancelled':'unknown',revoked?0:-(Date.now()+15000),
        revoked?'Original permission or message is no longer current.':'Waiting for the original recipient before submission.',id)
  }

  retry(batch:Batch,claimed:boolean) {
    const issue = 'Conversation or Home unavailable. Retained for another check.'
    this.transaction(db => {
      // A missing Thread journal cannot undo the separate submission marker.
      if (claimed && !db.prepare("SELECT 1 FROM hook_batches WHERE id=? AND status='unknown' AND due<0").get(batch.id)) return
      const open = db.prepare("SELECT id FROM hook_batches WHERE rule=? AND status='pending'").get(batch.schedule)
      if (!db.prepare("SELECT 1 FROM hook_rules WHERE id=? AND json_extract(body,'$.revision')=?").get(batch.schedule,batch.revision)) {
        this.finish(batch.id,'cancelled',undefined,issue)
        return
      }
      if (claimed && open) {
        db.prepare('UPDATE hook_hits SET batch=? WHERE batch=?').run(batch.id,open.id!)
        db.prepare('UPDATE context_ready SET through=max(through,(SELECT through FROM context_ready WHERE id=?)) WHERE id=?').run(open.id!,batch.id)
        db.prepare('UPDATE hook_batches SET size=size+(SELECT size FROM hook_batches WHERE id=?) WHERE id=?').run(open.id!,batch.id)
        db.prepare("UPDATE hook_batches SET status='cancelled',issue=? WHERE id=?").run('Merged into earlier pending receipt '+batch.id,open.id!)
      }
      db.prepare("UPDATE hook_batches SET status='pending',issue=?,due=? WHERE id=? AND status=?")
        .run(issue,Date.now()+15000,batch.id,claimed?'unknown':'pending')
    })
  }

  due(now:number) {
    return this.db.prepare(`SELECT w.subscription,w.cursor,w.since,w.more,COALESCE(d.revision,0) AS revision
      FROM hook_watches w LEFT JOIN context_delivery d USING(subscription) WHERE w.due<=? ORDER BY w.due LIMIT 4`)
      .all(now) as {subscription:string;cursor:string|null;since:number;more:number;revision:number}[]
  }

  freeze(sub:string, prior:string|null, cursor:string) {
    if (!this.db.prepare('UPDATE hook_watches SET cursor=? WHERE subscription=? AND cursor IS ?').run(cursor,sub,prior).changes) denied()
  }

  current(sub:string, cursor:string|null) {
    if (!this.db.prepare('SELECT 1 FROM hook_watches WHERE subscription=? AND cursor IS ?').get(sub,cursor)) denied()
  }

  postpone(sub:string, cursor:string|null, issue:string, due:number) {
    this.db.prepare('UPDATE hook_watches SET issue=?,due=? WHERE subscription=? AND cursor IS ?').run(issue,due,sub,cursor)
  }

  page(sub:ContextSubscription, scope:string, prior:string|null, cursor:string, more:boolean, events:ContextSignal[]) {
    this.transaction(db => {
      const key = sourceKey(sub.source), id = sub.subscriptionId
      this.current(id,prior)
      const now = Date.now()
      db.prepare('UPDATE hook_watches SET cursor=?,more=?,due=?,issue=NULL WHERE subscription=?').run(cursor,Number(more),now+(more?0:15000),id)
      // Only the native live adapter can classify. Store normal Human Context
      // records, never persist a reusable trigger flag on history items.
      appendSignals(db,key,sub,events.map(({automationEvent:_,...signal}) => signal))
      const rules = this.rows(id).filter(row => decodeRule(row.body).enabled)
      const read = db.prepare('SELECT seq,data FROM signals WHERE source=? AND native=?')
      // Restoring a metadata-only item assigns a new sequence even without a native edit.
      // Check the retired version too, without rebinding its receipt to a newly stored body.
      const seen = db.prepare(`SELECT 1 FROM hook_hits WHERE subscription=? AND seq=?
        UNION ALL SELECT 1 FROM past_signals CROSS JOIN hook_hits USING(seq)
        WHERE source=? AND json_extract(data,'$.id')=? AND json_extract(data,'$.retained')='metadata'
          AND subscription=? LIMIT 1`)
      for (const event of events) {
        if (!event.automationEvent || event.deleted || event.senderId === sub.source.accountId ||
            event.at > now || (event.updatedAt ?? event.at) > event.at) continue
        const row = rules.find(r => event.at > r.start && r.event === event.automationEvent) ??
          (event.automationEvent === 'mention' ? rules.find(r => event.at > r.start && r.event === 'group') : undefined)
        if (!row || event.at <= row.start) continue
        const signal = read.get(key,event.id)
        if (!signal || seen.get(id,signal.seq!,key,event.id,id)) continue
        const saved:ContextSignal = JSON.parse(String(signal.data))
        if (saved.deleted || saved.at !== event.at || saved.senderId !== event.senderId ||
            saved.updatedAt !== event.updatedAt || saved.updatedAtUs !== event.updatedAtUs) continue
        this.match(row,scope,Number(signal.seq),now)
      }
    })
  }

  private match(row:Row,scope:string,seq:number,now:number) {
    const db = this.db, rule = decodeRule(row.body)
    const open = db.prepare(`SELECT b.id,r.at FROM hook_batches b JOIN context_ready r USING(id)
      WHERE b.rule=? AND b.status='pending'`).get(row.id)
    let batch:number
    if (open) {
      batch = Number(open.id)
      db.prepare('UPDATE hook_batches SET size=size+1,due=? WHERE id=?')
        .run(Math.min(Number(open.at)+rule.maxWaitMs,now+rule.debounceMs),batch)
      db.prepare('UPDATE context_ready SET through=max(through,?) WHERE id=?').run(seq,batch)
    } else {
      // Multiple pages can close in the same clock millisecond.
      const last = db.prepare('SELECT at FROM context_ready WHERE subscription=? AND schedule=? ORDER BY id DESC LIMIT 1').get(row.subscription,row.id)
      const at = Math.max(now,Number(last?.at ?? 0)+1)
      batch = Number(db.prepare(`INSERT INTO context_ready(scope,at,subscription,schedule,submission,through)
        VALUES (?,?,?,?,?,?)`).run(scope,at,row.subscription,row.id,moteScheduleInputOperationId(row.id,at),seq).lastInsertRowid)
      db.prepare(`INSERT INTO hook_batches(id,rule,event,revision,status,due,size) VALUES (?,?,?,?,'pending',?,1)`)
        .run(batch,row.id,row.event,rule.revision,now+rule.debounceMs)
      if (rule.destination) db.prepare('UPDATE hook_batches SET destination=? WHERE id=?').run(JSON.stringify(rule.destination),batch)
    }
    db.prepare('INSERT INTO hook_hits VALUES (?,?,?)').run(row.subscription,seq,batch)
  }

  defer(batch:Batch) {
    const next = Date.now()+1000
    this.db.prepare("UPDATE hook_batches SET due=? WHERE id=? AND (status='pending' OR (status='unknown' AND due<0))")
      .run(batch.status==='pending'?next:-next,batch.id)
  }

  ready(now:number) {
    return this.db.prepare(`SELECT r.id,r.at,r.schedule,r.submission,r.subscription,b.revision,b.event,b.status,b.size
      FROM hook_batches b JOIN context_ready r USING(id) WHERE b.status='pending' AND b.due<=? ORDER BY b.due,b.id LIMIT 4`).all(now) as Batch[]
  }

  // Only a pending batch may lose members. Once claimed, a version change
  // invalidates admission instead of changing the original input in place.
  prune(batch:Batch) {
    const row = this.db.prepare(`SELECT count(*) AS n,max(h.seq) AS last FROM hook_hits h
      JOIN signals s USING(seq) WHERE h.batch=?`).get(batch.id)!
    if (row.n === batch.size || !row.n) return
    this.transaction(db => {
      if (!db.prepare("UPDATE hook_batches SET size=? WHERE id=? AND status='pending' AND size=?")
        .run(row.n!,batch.id,batch.size).changes) return
      db.prepare('UPDATE context_ready SET through=? WHERE id=?').run(row.last!,batch.id)
      batch.size = Number(row.n)
    })
  }

  verify(batch:Batch) {
    const rule = this.db.prepare('SELECT body FROM hook_rules WHERE id=? AND subscription=?').get(batch.schedule,batch.subscription)
    if (!rule) return denied()
    const saved = decodeRule(String(rule.body))
    if (!saved.enabled || saved.revision !== batch.revision) denied()
    const count = this.db.prepare('SELECT count(*) AS n FROM hook_hits h JOIN signals s USING(seq) WHERE h.batch=?').get(batch.id)
    if (Number(count?.n) !== batch.size) denied()
    return saved
  }

  claim(batch:Batch) {
    return !!this.db.prepare(`UPDATE hook_batches SET status='unknown',due=-1 WHERE id=? AND status='pending' AND size=?`)
      .run(batch.id,batch.size).changes
  }

  // Only the original, unsubmitted preparation can cross this boundary.
  beginSubmission(id:number, ref:{threadId?:string;agentSessionId:string}, issue:string) {
    if (!this.db.prepare(`UPDATE hook_batches SET due=0,threadId=?,agentSessionId=?,issue=?
      WHERE id=? AND status='unknown' AND due<0`).run(ref.threadId ?? null,ref.agentSessionId,issue,id).changes) denied()
  }

  finish(id:number, status:AutomationHookExecution['status'], ref?:{threadId?:string;agentSessionId:string},issue?:string) {
    this.db.prepare(`UPDATE hook_batches SET status=?,due=0,threadId=coalesce(?,threadId),agentSessionId=coalesce(?,agentSessionId),issue=?
      WHERE id=? AND status IN ('unknown','accepted')`).run(status,ref?.threadId ?? null,ref?.agentSessionId ?? null,issue ?? null,id)
  }

  execution(id:number): AutomationHookExecution|undefined {
    const row = this.db.prepare('SELECT * FROM hook_batches WHERE id=?').get(id)
    if (!row) return
    const destination = row.destination ? parseAutomationConversationTarget(JSON.parse(String(row.destination)),'CONTROL_PROTOCOL_ERROR') : undefined
    return { event:row.event as Rule['event'], revision:Number(row.revision), count:Number(row.size),
      status:row.status as AutomationHookExecution['status'],
      ...(destination ? {destination} : {}),
      ...(row.threadId ? {threadId:String(row.threadId)} : {}),
      ...(row.agentSessionId ? {agentSessionId:String(row.agentSessionId)} : {}),
      ...(row.issue ? {issue:String(row.issue)} : {}) }
  }
}

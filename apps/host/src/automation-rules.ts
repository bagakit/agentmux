import { randomUUID } from 'node:crypto'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { AgentMuxError, parseAutomationConversationTarget, validateAgentPromptInputKey, type ContinuousProgressInputReference, type AutomationHook, type AutomationHookExecution, type AutomationHookParamsMap,
  type AutomationHookRule, type ContextSignal, type ContextSubscription, type DelegatedHookObservation } from '@agentmux/core'
import { moteScheduleInputOperationId } from '@agentmux/core/schedule-rpc'
import { allowsSummaryText, appendSignals, restrictExistingSummaries } from './context/human/signals.js'
import type { ContextChanges } from './context/changes.js'
import { sourceKey } from './context/human/sources.js'
import type { ContextPageRunner, ContextQuotaAdmission } from './context/store.js'

import { canTriage, changeObservation, eventRule, installTriage, selectMatter, textRequired, type Matter } from './automation-triage.js'
import { ReactionWatch, reactionSchema, type ReactionDecision } from './automation-reactions.js'

export const liveIntervalMs = 15000
type Settings = AutomationHookParamsMap['automation.hook']
type Rule = AutomationHookRule & { enabled:boolean }
// A Host predating conversation destinations reads only enabled. It must never
// interpret a missing thread policy as permission to start a new Thread.
function encodeRule({ enabled, ...fields }: Rule) {
  if (fields.triage) return JSON.stringify({...fields,triageEnabled:enabled})
  return JSON.stringify(fields.destination || fields.thread === 'per-occurrence'
    ? { ...fields, conversationEnabled:enabled } : { ...fields, enabled })
}
export function decodeRule(body: string): Rule {
  const { conversationEnabled, triageEnabled, ...rule } = JSON.parse(body)
  if (triageEnabled !== undefined) return { ...rule, enabled:triageEnabled }
  return conversationEnabled === undefined ? rule : { ...rule, enabled:conversationEnabled }
}
type Row = { id:string; subscription:string; event:Rule['event']; body:string; start:number; managed:number }
type Batch = { id:number; at:number; schedule:string; submission:string; subscription:string; revision:number; event:Rule['event']; status:AutomationHookExecution['status']; size:number; inputEpoch?:string|null }
type DueBatch = Batch & { nextAttemptAt: number }
const denied = (): never => { throw new AgentMuxError('Check the original live grant, delegation and adapter.', 'CONTROL_PERMISSION_DENIED') }
const conflict = (): never => { throw new AgentMuxError('Read the current event rules before editing this revision.', 'INVALID_CONTROL_REQUEST') }

// Every delegation permits count-only Threads. Sending to the private Main and
// reading matches in a dedicated Thread are separate choices, never additive.
function permits(rule:AutomationHookRule, scope:DelegatedHookObservation | null | undefined) {
  if (rule.triage) return false
  if (rule.destination) return rule.destination.kind === 'mote' && scope === 'main'
  if (!rule.access) return true
  return rule.thread === 'reuse' && (scope === 'around' || scope === 'hits' && rule.access === 'hits')
}

// Only executable rules create watches. A separate live cursor prevents browsing,
// review, heartbeat sync or personal range imports from consuming a trigger.
export const hookFactSchema = `
  CREATE INDEX IF NOT EXISTS hook_versions ON hook_hits(seq,batch);
  CREATE TABLE IF NOT EXISTS hook_inputs (
    id INTEGER PRIMARY KEY REFERENCES hook_batches(id), inputEpoch TEXT, inputKey TEXT);
  CREATE TABLE IF NOT EXISTS hook_reply_hits (
    batch INTEGER NOT NULL REFERENCES hook_batches(id), seq INTEGER NOT NULL, PRIMARY KEY(batch,seq)) WITHOUT ROWID;
  ${reactionSchema}`

/** Older recipient checks could leave a positive deadline on a frozen batch.
 * Only repair preparations with an active watch and no submission evidence.
 * The runner still verifies the original permission, revision, epoch and input. */
export function restoreHookPreparations(db: DatabaseSync) {
  if (!db.prepare("SELECT 1 FROM hook_batches WHERE status='unknown' AND due>0 LIMIT 1").get()) return
  // Older layouts can carry submission facts directly on the batch.
  const columns = new Set(db.prepare("PRAGMA table_info(hook_batches)").all().map(column => column.name))
  db.exec(`UPDATE hook_batches SET due=-due
    WHERE status='unknown' AND due>0 AND threadId IS NULL AND agentSessionId IS NULL
      ${columns.has('inputKey') ? 'AND inputKey IS NULL' : ''}
      ${columns.has('inputEpoch') ? 'AND inputEpoch IS NULL' : ''}
      AND NOT EXISTS (SELECT 1 FROM hook_inputs WHERE id=hook_batches.id AND inputKey IS NOT NULL)
      AND EXISTS (SELECT 1 FROM context_ready r JOIN hook_watches w ON w.subscription=r.subscription
        WHERE r.id=hook_batches.id AND r.schedule=hook_batches.rule)`)
}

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
    PRIMARY KEY(subscription,seq,batch));
  CREATE INDEX IF NOT EXISTS hook_members ON hook_hits(batch,seq);
  ${hookFactSchema}`

const pendingBatches = `SELECT r.id,r.at,r.schedule,r.submission,r.subscription,b.revision,b.event,b.status,b.size,i.inputEpoch,
  abs(b.due) AS nextAttemptAt
  FROM hook_batches b JOIN context_ready r USING(id) LEFT JOIN hook_inputs i USING(id)`

export class AutomationRules {
  constructor(private readonly db: DatabaseSync,
    readonly transaction: <T>(work: (db: DatabaseSync) => T) => T,
    private readonly notifications: ContextChanges,
    private readonly quotaAdmission?: ContextPageRunner) {}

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

  get reactions() { return new ReactionWatch(this.db) }

  reactionChanges(sub:ContextSubscription, issueChanged:boolean, matched=false) {
    if (matched) this.notifications.grant('activity',sub)
    if (issueChanged) this.notifications.grant('hook',sub)
  }

  enabledEvents(subscription:string) {
    return this.rows(subscription).filter(row=>decodeRule(row.body).enabled).map(row=>row.event)
  }

  private retention(sub:ContextSubscription) {
    return this.db.prepare('SELECT retention FROM personal_sources WHERE source=?').get(sourceKey(sub.source))?.retention === 'metadata'
      ? 'metadata' : 'full'
  }

  followUp(sub:ContextSubscription, request:NonNullable<Settings['followUp']>, agent:boolean) {
    if (request.action==='renew') {
      const batch = this.db.prepare("SELECT coalesce(following,id) AS root FROM hook_batches WHERE id=? AND event='reaction'")
        .get(request.receiptId)
      if (batch && !this.reactions.covers(sub.subscriptionId,Number(batch.root))) denied()
    }
    changeObservation(this.db,sub,request.receiptId,request.action,agent,this.retention(sub),
      (schedule,revision) => this.rule({schedule,revision,subscription:sub.subscriptionId}))
  }

  describe(subscription:string, executable:boolean, agent=false): Partial<AutomationHook> {
    const grant = this.grant(subscription)
    if (agent && !grant) return {}
    const issue = this.db.prepare('SELECT issue FROM hook_watches WHERE subscription=?').get(subscription)?.issue
    const rules = this.rows(subscription).map(row => {
      const rule = decodeRule(row.body)
      const problem = rule.event==='reaction' ? this.reactions.issue(subscription) ?? issue : issue
      return { ...rule, ...(row.managed && (rule.access || rule.destination) && { managedByMain:true as const }),
        ...(rule.enabled && problem && { issue:String(problem) }) }
    })
    return executable || grant || rules.length ? { executable, delegated:!!grant, rules,
      ...(grant?.scope && {delegatedObservation:grant.scope}) } : {}
  }

  private cancel(id:string) {
    // Prefer hook_preparing by rule over walking the scheduler's global due range.
    return this.db.prepare(`UPDATE hook_batches SET status='cancelled'
      WHERE rule=? AND (status='pending' OR (status='unknown' AND likely(due<0)))`).run(id).changes
  }

  private hasPeriods() {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hook_mention_periods'").get()
  }

  // Old stores have only the last configuration. Do not infer a fallback
  // for an interval that may have belonged to an earlier mention revision.
  private ensurePeriods() {
    if (this.hasPeriods()) return
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS hook_mention_periods (
        subscription TEXT NOT NULL,start INTEGER NOT NULL,end INTEGER NOT NULL,PRIMARY KEY(subscription,start));
      INSERT INTO hook_mention_periods
      SELECT g.subscription,g.start,m.start FROM hook_rules AS g JOIN hook_rules AS m USING(subscription)
      WHERE g.event='group' AND m.event='mention' AND g.start<m.start AND json_extract(m.body,'$.revision')>1;`)
  }

  private clearPeriods(sub:string) {
    if (this.hasPeriods()) this.db.prepare('DELETE FROM hook_mention_periods WHERE subscription=?').run(sub)
  }

  // Only the current group rule can receive a fallback. Keep the times when a
  // previous mention rule won against it, never that rule's prompt or destination.
  private endPeriod(sub:string, event:Rule['event'], start:number, end:number) {
    if (event==='group') return this.clearPeriods(sub)
    if (event!=='mention') return
    const group = this.rows(sub).find(row => row.event==='group' && decodeRule(row.body).enabled)
    if (!group) return
    const from = Math.max(start,group.start)
    if (from >= end) return
    if (!this.db.prepare(`UPDATE hook_mention_periods SET end=? WHERE subscription=? AND end=?
      AND start=(SELECT max(start) FROM hook_mention_periods WHERE subscription=?)`).run(end,sub,from,sub).changes)
      this.db.prepare('INSERT INTO hook_mention_periods VALUES (?,?,?)').run(sub,from,end)
  }

  /** Keep prompts and original receipts. Never replay a pending batch from a prior delivery period. */
  delivery(subscription:string, receiving:boolean) {
    this.clearPeriods(subscription)
    const now = Date.now()
    let enabled = false, cancelled = false
    for (const row of this.rows(subscription)) {
      const saved = decodeRule(row.body)
      if (!saved.enabled) continue
      enabled = true
      if (this.cancel(row.id)) cancelled = true
      this.db.prepare('UPDATE hook_rules SET body=?,start=? WHERE id=?')
        .run(encodeRule({...saved,revision:saved.revision+1}),now,row.id)
    }
    this.db.prepare('DELETE FROM hook_watches WHERE subscription=?').run(subscription)
    if (receiving && enabled)
      this.db.prepare('INSERT INTO hook_watches(subscription,since,due) VALUES (?,?,0)').run(subscription,now)
    return cancelled
  }

  revoke(subscription:string) {
    this.clearPeriods(subscription)
    let cancelled = false
    for (const row of this.rows(subscription)) if (this.cancel(row.id)) cancelled = true
    this.db.prepare('DELETE FROM hook_delegates WHERE subscription=?').run(subscription)
    this.db.prepare('DELETE FROM hook_watches WHERE subscription=?').run(subscription)
    this.db.prepare('DELETE FROM hook_reaction_watch WHERE subscription=?').run(subscription)
    this.db.prepare('DELETE FROM hook_rules WHERE subscription=?').run(subscription)
    return cancelled
  }

  configure({subscriptionId: sub,rule,enabled,delegated,delegatedObservation}:Settings, executable:boolean, agent:boolean, receiving=true) {
    const db = this.db, now = Date.now()
    let cancelled = false
    if (agent) {
      const grant = this.grant(sub)
      if (delegated !== undefined || !rule || !grant || !permits(rule,grant.scope)) denied()
    }
    this.ensurePeriods()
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
        this.endPeriod(sub,saved.event,row.start,now)
        if (this.cancel(row.id)) cancelled = true
        db.prepare('UPDATE hook_rules SET body=? WHERE id=?').run(encodeRule({...saved,enabled:false,revision:saved.revision+1}),row.id)
      }
    }
    if (rule) {
      if (enabled && !executable) denied()
      if (rule.triage) {
        installTriage(db)
        if (enabled && rule.event==='reaction') this.reactions.begin(sub)
        if (rule.event === 'reaction' && !db.prepare("SELECT 1 FROM pragma_table_info('hook_hits') WHERE name='batch' AND pk=3").get()) {
          // A reaction and a normal arrival may point to the same original.
          // Copy only the three indexed identifiers inside this settings transaction.
          db.exec(`CREATE TABLE hook_hit_migration (subscription TEXT NOT NULL, seq INTEGER NOT NULL, batch INTEGER NOT NULL,
            PRIMARY KEY(subscription,seq,batch));
            INSERT INTO hook_hit_migration SELECT subscription,seq,batch FROM hook_hits;
            DROP TABLE hook_hits;
            ALTER TABLE hook_hit_migration RENAME TO hook_hits;
            CREATE INDEX hook_members ON hook_hits(batch,seq);
            CREATE INDEX hook_versions ON hook_hits(seq,batch);`)
        }
      }
      const previous = this.rows(sub).find(r => r.event === rule.event)
      const saved = previous && decodeRule(previous.body)
      const revision = saved?.revision ?? 0
      if (revision !== rule.revision || (!previous && !enabled)) conflict()
      // A full replacement also changes any omitted user-only settings.
      if (agent && !previous?.managed && (saved?.access || saved?.destination)) denied()
      // A change of disclosure scope must not expose old dedicated history to a new prompt owner.
      const separate = saved && saved.access !== rule.access
      if (previous) {
        if (saved?.enabled) this.endPeriod(sub,saved.event,previous.start,now)
        if (this.cancel(previous.id)) cancelled = true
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
    return cancelled
  }

  active() {
    return !!this.db.prepare(`SELECT 1 FROM hook_watches
      UNION ALL SELECT 1 FROM hook_batches WHERE status='unknown' AND due=0 LIMIT 1`).get()
  }

  // Keep unsubmitted preparations in one indexed range. -1 is the initial
  // preparation, -time is a delayed check. Zero stays receipt-only.
  preparing(now:number) {
    // Scan hook_due backwards so a freshly deferred batch cannot hide an older retry.
    const rows = this.db.prepare(`${pendingBatches} WHERE b.status='unknown' AND b.due BETWEEN ? AND -1 ORDER BY b.due DESC LIMIT 8`).all(-now) as DueBatch[]
    if (rows.length === 8) {
      // The reverse scan also takes the newest IDs first at a tied deadline.
      // Replace only the boundary group with an indexed forward scan.
      const at = rows[7]!.nextAttemptAt
      rows.length = rows.findIndex(row => row.nextAttemptAt === at)
      rows.push(...this.db.prepare(`${pendingBatches} WHERE b.status='unknown' AND b.due=? ORDER BY b.id LIMIT ?`)
        .all(-at,8-rows.length) as DueBatch[])
    }
    return rows
  }

  // Only inspect the retained cursor IDs. Paused and revoked batches
  // leave the due queue, so polling alone cannot reclaim their progress.
  retiredPreparation(ids:number[]) {
    const row = this.db.prepare(`SELECT slot.value AS id FROM json_each(?) slot WHERE NOT EXISTS
      (SELECT 1 FROM hook_batches WHERE id=slot.value AND status='unknown' AND due<0) LIMIT 1`).get(JSON.stringify(ids))
    return row && Number(row.id)
  }

  // Scan only unresolved submissions, in bounded index order. The cursor is
  // ephemeral. Reopening may repeat an inspection but never a submission.
  submitted(after:number) {
    return this.db.prepare(`SELECT r.id,r.at,r.schedule,r.submission,r.subscription,b.revision,b.event,b.status,b.size,
      b.threadId,b.agentSessionId FROM hook_batches b CROSS JOIN context_ready r USING(id)
      WHERE b.status='unknown' AND b.due=0 AND b.id>? ORDER BY b.id LIMIT 4`).all(after) as
      (Batch & {threadId:string|null;agentSessionId:string|null})[]
  }

  // A claim freezes the batch. Reschedule only the preparation, never merge
  // later arrivals into it. Zero is the durable, one-way submission boundary.
  settlePreparation(id:number, revoked:boolean,issue='Waiting for the original recipient before submission.',retryAt=Date.now()+liveIntervalMs) {
    const result = this.db.prepare(`UPDATE hook_batches SET status=$status,due=$due,issue=$issue
      WHERE id=$id AND status='unknown' AND due<0 AND (status IS NOT $status OR issue IS NOT $issue)`)
      .run({ $status:revoked?'cancelled':'unknown', $due:revoked?0:-retryAt,
        $issue:revoked?'Original permission or message is no longer current.':issue, $id:id })
    if (result.changes) this.notifications.grant('activity', id)
    else if (!revoked) this.db.prepare("UPDATE hook_batches SET due=? WHERE id=? AND status='unknown' AND due<0").run(-retryAt,id)
  }

  retry(batch:DueBatch) {
    const issue = 'Conversation or Home unavailable. Retained for another check.', due = Date.now()+liveIntervalMs
    const result = this.db.prepare("UPDATE hook_batches SET issue=?,due=? WHERE id=? AND status='pending' AND due=? AND issue IS NOT ?")
      .run(issue,due,batch.id,batch.nextAttemptAt,issue)
    if (result.changes) this.notifications.grant('activity', batch.subscription)
    else this.db.prepare("UPDATE hook_batches SET due=? WHERE id=? AND status='pending' AND due=?").run(due,batch.id,batch.nextAttemptAt)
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
    const row = this.db.prepare('SELECT issue FROM hook_watches WHERE subscription=? AND cursor IS ?').get(sub,cursor)
    if (!row) return denied()
    return row.issue
  }

  postpone(sub:string, cursor:string|null, issue:string, due:number) {
    const result = this.db.prepare('UPDATE hook_watches SET issue=?,due=? WHERE subscription=? AND cursor IS ? AND issue IS NOT ?').run(issue,due,sub,cursor,issue)
    if (result.changes) this.notifications.grant('hook', sub)
    else this.db.prepare('UPDATE hook_watches SET due=? WHERE subscription=? AND cursor IS ?').run(due,sub,cursor)
  }

  page(sub:ContextSubscription, scope:string, prior:string|null, cursor:string, more:boolean, events:ContextSignal[], inputEpoch?:string, selfSenderId=sub.source.accountId, warning?:string) {
    let written = 0, withdrawn = 0, matched = false, issueChanged = false
    const saved = this.transaction(db => {
      const key = sourceKey(sub.source), id = sub.subscriptionId
      const oldIssue = this.current(id,prior)
      const now = Date.now()
      const writePage = (pageEvents: ContextSignal[]) => {
        written = appendSignals(db,key,sub,pageEvents)
        const rules = this.rows(id).map(row=>({...row,rule:decodeRule(row.body)})).filter(row=>row.rule.enabled)
        const triageEnabled = rules.some(row=>row.rule.triage)
        const retention = triageEnabled ? this.retention(sub) : 'full'
        // Live polling may win the race with account discovery. Remember the
        // same native hit across temporary grants in this page transaction.
        const remember = triageEnabled && pageEvents.length ? db.prepare(`INSERT OR IGNORE INTO hook_intake_seen(owner,source,native,at)
          SELECT owner,source,?,? FROM hook_intake_sources WHERE subscription=? AND expires IS NOT NULL`) : undefined
        this.ensurePeriods()
        const past = db.prepare(`SELECT end FROM hook_mention_periods
          WHERE subscription=? AND start<=? ORDER BY start DESC LIMIT 1`)
        const read = db.prepare('SELECT seq,data FROM signals WHERE source=? AND native=?')
        const seen = db.prepare(`SELECT 1 FROM hook_hits h JOIN hook_batches b ON b.id=h.batch
          WHERE h.subscription=? AND h.seq=? AND (b.event!='reaction' OR NOT EXISTS (SELECT 1 FROM hook_reaction_actions WHERE batch=b.id AND seq=h.seq))
          UNION ALL SELECT 1 FROM past_signals CROSS JOIN hook_hits h USING(seq) JOIN hook_batches b ON b.id=h.batch
          WHERE source=? AND json_extract(data,'$.id')=? AND json_extract(data,'$.retained')='metadata'
            AND h.subscription=? AND (b.event!='reaction' OR NOT EXISTS (SELECT 1 FROM hook_reaction_actions WHERE batch=b.id AND seq=h.seq)) LIMIT 1`)
        // Newest-first pages can include both a trigger and its later reply.
        // Keep the shared storage sequence unchanged while classifying them.
        for (const event of triageEnabled ? [...pageEvents].sort((a,b)=>a.at-b.at) : pageEvents) {
          const kind = event.automationEvent
          if (!kind || kind==='reaction' || event.edited || event.deleted || (kind==='command') !== (event.senderId===selfSenderId) ||
              event.at > now || (event.updatedAt ?? event.at) > event.at) continue
          let row = eventRule(kind,type=>rules.find(r=>event.at>=r.start && r.event===type),
            ()=>Number(past.get(id,event.at)?.end ?? 0)>event.at)
          let matter: Matter|undefined
          // A reply in an already watched native topic may lack another mention.
          // Look only at enabled rules on this exact grant, never all prior hits.
          if (kind==='group' && (event.threadId || event.parentId)) {
            for (const candidate of rules) {
              const {triage,revision} = candidate.rule
              if (!triage?.followUpMs || candidate.start > event.at || !canTriage(sub,retention,candidate.event)) continue
              const continuation = selectMatter(db,candidate.id,revision,triage,event,now,true)
              if (continuation && candidate.event==='reaction' && !this.reactions.covers(id,continuation.following!)) continue
              if (continuation && (!matter || continuation.following! > matter.following!)) {
                row=candidate
                matter=continuation
              }
            }
          }
          if (!row) continue
          if (row.rule.triage) {
            if (!canTriage(sub,retention,row.event)) continue
            matter ??= selectMatter(db,row.id,row.rule.revision,row.rule.triage,event,now,false)
            if (!matter) continue
          }
          const signal = read.get(key,event.id)
          if (!signal || seen.get(id,signal.seq!,key,event.id,id)) continue
          // A previously promoted reply cannot revert to a new continuation on overlap.
          // Keep independent non-reaction rules eligible on this same message.
          if (row.event==='reaction' && db.prepare(`SELECT 1 FROM hook_hits WHERE subscription=? AND seq=?
            UNION ALL SELECT 1 FROM hook_reaction_withdrawn WHERE subscription=? AND seq=? LIMIT 1`)
            .get(id,signal.seq!,id,signal.seq!)) continue
          const saved:ContextSignal = JSON.parse(String(signal.data))
          if (saved.deleted || saved.edited || saved.at !== event.at || saved.senderId !== event.senderId ||
              saved.updatedAt !== event.updatedAt || saved.updatedAtUs !== event.updatedAtUs) continue
          const batch = this.match(row,scope,Number(signal.seq),now,inputEpoch,matter)
          // An ordinary reply may share a batch with its trigger. Its presence
          // cannot stand in for that trigger if the original is later retired.
          if (kind==='group' && row.event!=='group')
            db.prepare('INSERT INTO hook_reply_hits(batch,seq) VALUES(?,?)').run(batch,signal.seq!)
          remember?.run(event.id,event.at,id)
          matched = true
        }
        db.prepare('UPDATE hook_watches SET cursor=?,more=?,due=?,issue=? WHERE subscription=?')
          .run(cursor,Number(more),now+(more?0:liveIntervalMs),warning??null,id)
      }
      let admission: ContextQuotaAdmission
      if (this.quotaAdmission) {
        admission = this.quotaAdmission(db,events,writePage,
          retractions => { withdrawn = appendSignals(db,key,sub,retractions) })
      } else {
        writePage(events)
        admission = { events, advance:true }
      }
      const issue = admission.advance ? warning??null : admission.issue ?? 'Context page was not admitted. Retain the original cursor and retry.'
      issueChanged = oldIssue !== issue
      if (issue && !admission.advance) db.prepare('UPDATE hook_watches SET issue=?,due=? WHERE subscription=? AND cursor IS ?')
        .run(issue,now+liveIntervalMs,id,prior)
      return admission
    })
    // A quota rollback can retain withdrawals without committing hits or advancing the watch.
    if (saved.advance ? written : withdrawn) this.notifications.publish({ kind: 'collection', source: sub.source })
    if (saved.advance && matched) this.notifications.grant('activity', sub)
    if (issueChanged) this.notifications.grant('hook', sub)
    return saved
  }

  applyReaction(sub:ContextSubscription,scope:string,ruleId:string,event:ContextSignal,seq:number,
    inputEpoch?:string,selfSenderId=sub.source.accountId):ReactionDecision|undefined {
    const watch=this.reactions
    const row=this.rows(sub.subscriptionId).find(item=>item.id===ruleId && item.event==='reaction')
    if (!row || event.automationEvent!=='reaction' || event.senderId!==selfSenderId || event.edited || event.deleted ||
        !event.parentId || !event.automationKey || event.at > Date.now()) return
    const rule=decodeRule(row.body)
    if (!rule.enabled || !rule.triage || !canTriage(sub,this.retention(sub),row.event)) return
    const sample={at:event.at,key:event.automationKey,sequence:seq,revision:rule.revision}
    if (event.at < row.start) return {...sample,reason:'before-start'}
    const original=watch.original(sub,ruleId,event,seq)
    if (!original) return {...sample,reason:'original-unavailable'}
    if ('reason' in original) return {...sample,...original}
    const matter=selectMatter(this.db,ruleId,rule.revision,rule.triage,original,Date.now(),false,
      root=>watch.covers(sub.subscriptionId,root))
    if (!matter) return {...sample,reason:'unlisted-key'}
    // A reply already in the open batch becomes a trigger here.
    const batch=this.match(row,scope,seq,Date.now(),inputEpoch,matter,true)
    this.db.prepare('DELETE FROM hook_reply_hits WHERE batch=? AND seq=?').run(batch,seq)
    watch.record(sub,ruleId,event,seq,batch)
    return {...sample,reason:'matched',receiptId:batch}
  }

  private match(row:Row,scope:string,seq:number,now:number,inputEpoch?:string,matter?:Matter,reaction=false) {
    const db = this.db, rule = decodeRule(row.body)
    const open = db.prepare(`SELECT b.id,r.at,i.inputEpoch${matter ? ',b.following' : ''} FROM hook_batches b JOIN context_ready r USING(id) LEFT JOIN hook_inputs i USING(id)
      WHERE b.rule=? AND b.status='pending'${matter ? ' AND b.matter=? AND b.shortcut=?' : ''}`)
      .get(row.id,...(matter ? [matter.key,matter.shortcut] : []))
    let batch:number
    const sameWindow = !matter || !matter.until && (!matter.following || (open?.following ?? open?.id)===matter.following)
    const previousGrant = reaction && open && !this.reactions.covers(row.subscription,Number(open.following ?? open.id))
    if (open && sameWindow && !previousGrant && (open.inputEpoch ?? undefined) === inputEpoch) {
      batch = Number(open.id)
      if (row.event==='reaction' && db.prepare('SELECT 1 FROM hook_hits WHERE batch=? AND seq=?').get(batch,seq)) return batch
      db.prepare('UPDATE hook_batches SET size=size+1,due=? WHERE id=?')
        .run(Math.min(Number(open.at)+rule.maxWaitMs,now+rule.debounceMs),batch)
      db.prepare('UPDATE context_ready SET through=max(through,?) WHERE id=?').run(seq,batch)
    } else {
      if (open) db.prepare("UPDATE hook_batches SET status='unknown',due=-max(1,due) WHERE id=? AND status='pending'").run(open.id!)
      // Multiple pages can close in the same clock millisecond.
      const last = db.prepare('SELECT at FROM context_ready WHERE subscription=? AND schedule=? ORDER BY id DESC LIMIT 1').get(row.subscription,row.id)
      const at = Math.max(now,Number(last?.at ?? 0)+1)
      batch = Number(db.prepare(`INSERT INTO context_ready(scope,at,subscription,schedule,submission,through)
        VALUES (?,?,?,?,?,?)`).run(scope,at,row.subscription,row.id,moteScheduleInputOperationId(row.id,at),seq).lastInsertRowid)
      const fields = matter ? ',matter,shortcut,observedAt,observingUntil,following,commentId' : ''
      db.prepare(`INSERT INTO hook_batches(id,rule,event,revision,status,due,size${fields})
        VALUES (?,?,?,?,'pending',?,1${matter ? ',?,?,?,?,?,?' : ''})`)
        .run(batch,row.id,row.event,rule.revision,now+rule.debounceMs,
          ...(matter ? [matter.key,matter.shortcut,matter.since,matter.until??null,matter.following??null,matter.commentId??null] : []))
      if (inputEpoch !== undefined) db.prepare('INSERT INTO hook_inputs(id,inputEpoch) VALUES (?,?)').run(batch,inputEpoch)
      if (rule.destination) db.prepare('UPDATE hook_batches SET destination=? WHERE id=?').run(JSON.stringify(rule.destination),batch)
    }
    db.prepare('INSERT INTO hook_hits VALUES (?,?,?)').run(row.subscription,seq,batch)
    return batch
  }

  defer(batch:DueBatch) {
    // Collection may have frozen this batch or extended its debounce while we waited.
    // A stale recipient check cannot move a newer deadline or change its phase.
    const sign = batch.status === 'pending' ? 1 : -1
    this.db.prepare('UPDATE hook_batches SET due=? WHERE id=? AND status=? AND due=? AND due!=0')
      .run(sign*(Date.now()+1000),batch.id,batch.status,sign*batch.nextAttemptAt)
  }

  // A second window lets unrelated destinations pass four deferred heads.
  ready(now:number) {
    return this.db.prepare(`${pendingBatches} WHERE b.status='pending' AND b.due<=? ORDER BY b.due,b.id LIMIT 8`).all(now) as DueBatch[]
  }

  // Recheck only the originally admitted versions. Return bounded metadata,
  // never message bodies, and do not scan an unrelated archive.
  commentId(batch:Batch) {
    const id = this.db.prepare('SELECT commentId FROM hook_batches WHERE id=? AND rule=? AND revision=?')
      .get(batch.id,batch.schedule,batch.revision)?.commentId
    if (typeof id!=='string' || !id) return denied()
    return id
  }

  originals(batch:Batch,after:number) {
    return this.db.prepare(`SELECT h.seq,s.native AS id,json_extract(s.data,'$.at') AS at,
      json_extract(s.data,'$.senderId') AS sender FROM hook_hits h JOIN signals s ON s.seq=h.seq
      WHERE h.batch=? AND h.seq>? ORDER BY h.seq LIMIT 50`).all(batch.id,after) as
      {seq:number;id:string;at:number;sender:string}[]
  }

  // Retire originals without admitting new messages or advancing a cursor.
  // A quota-bound live page must commit its ordinary edits and hits together.
  changes(sub:ContextSubscription,events:ContextSignal[],beforePage=false) {
    const deferEdits = beforePage && !!this.quotaAdmission
    const changed = events.filter(e=>e.deleted || !deferEdits && (e.edited || e.updatedAtUs!==undefined || (e.updatedAt ?? e.at)>e.at))
    const restricted = events.filter(event => !event.deleted && !allowsSummaryText(event))
    if (!changed.length && !restricted.length) return
    let issue: string | undefined
    const updated = this.transaction(db=>{
      const source = sourceKey(sub.source)
      let written = 0, withdrawn = 0
      const write = (items:ContextSignal[]) => appendSignals(db,source,'existing',items)
      if (this.quotaAdmission && changed.some(event => !event.deleted)) {
        const saved = this.quotaAdmission(db,changed,items => { written = write(items) },
          items => { withdrawn = write(items) })
        if (!saved.advance) {
          written = withdrawn
          issue = saved.issue
        }
      } else written = write(changed)
      return written + restrictExistingSummaries(db,source,restricted)
    })
    if (updated) this.notifications.publish({ kind: 'collection', source: sub.source })
    return issue
  }

  // Membership is closed to new hits. Only a first preparation without an
  // input claim may now discard retired versions from the original count.
  prune(batch:Batch) {
    const row = this.db.prepare(`SELECT count(*) AS n,max(h.seq) AS last FROM hook_hits h
      JOIN signals s USING(seq) WHERE h.batch=?`).get(batch.id)!
    if (row.n === batch.size || !row.n) return
    const pruned = this.transaction(db => {
      if (!db.prepare("UPDATE hook_batches SET size=? WHERE id=? AND status='unknown' AND due<0 AND size=?")
        .run(row.n!,batch.id,batch.size).changes) return
      db.prepare('UPDATE context_ready SET through=? WHERE id=?').run(row.last!,batch.id)
      return true
    })
    if (pruned) {
      batch.size = Number(row.n)
      this.notifications.grant('activity', batch.subscription)
    }
  }

  rule(batch:Pick<Batch,'schedule'|'subscription'|'revision'>) {
    const rule = this.db.prepare('SELECT body FROM hook_rules WHERE id=? AND subscription=?').get(batch.schedule,batch.subscription)
    if (!rule) return denied()
    const saved = decodeRule(String(rule.body))
    if (!saved.enabled || saved.revision !== batch.revision) denied()
    return saved
  }

  triage(batch:Batch,rule:AutomationHookRule) {
    if (batch.event!==rule.event) return denied()
    if (!rule.triage) {
      if (['command','reaction','broadcast','document-mention'].includes(rule.event)) return denied()
      return
    }
    const row = this.db.prepare(`SELECT b.shortcut,b.following,b.status,root.observingUntil,root.status AS rootStatus,
      EXISTS(SELECT 1 FROM hook_hits h JOIN signals s USING(seq) WHERE h.batch=b.id AND NOT EXISTS (
        SELECT 1 FROM hook_reply_hits f WHERE f.batch=b.id AND f.seq=h.seq)) AS triggered,
      COALESCE(p.retention,'full') AS retention FROM hook_batches b
      JOIN hook_batches root ON root.id=COALESCE(b.following,b.id) AND root.rule=b.rule AND root.revision=b.revision
      JOIN subscriptions s ON s.id=? LEFT JOIN personal_sources p ON p.source=s.source
      WHERE b.id=? AND b.rule=? AND b.revision=? AND b.matter!=''`).get(batch.subscription,batch.id,batch.schedule,batch.revision)
    if (!row || row.status==='cancelled' || row.following && (!row.observingUntil || row.rootStatus==='cancelled' || row.rootStatus==='failed') ||
        row.retention!=='full' && textRequired(rule.event)) return denied()
    if (batch.event==='reaction' && row.following && !this.reactions.covers(batch.subscription,Number(row.following))) denied()
    if (!row.triggered) {
      if (!row.following) return denied()
      if (row.rootStatus!=='accepted' && row.rootStatus!=='completed')
        throw new AgentMuxError('Waiting for confirmation of the original trigger.', 'CONTEXT_VERSION_UNCONFIRMED')
    }
    const shortcut = rule.triage.shortcuts?.[Number(row.shortcut)]
    if ((rule.event==='command' || rule.event==='reaction') && !shortcut) return denied()
    return {triggered:!!row.triggered,prompt:row.triggered ? shortcut?.prompt : undefined,following:row.following ? Number(row.following) : undefined,
      observingUntil:Number(row.observingUntil)>Date.now() ? Number(row.observingUntil) : undefined}
  }

  verify(batch:Batch) {
    const triage = this.triage(batch,this.rule(batch))
    if (batch.event==='reaction' && triage?.triggered) this.reactions.checkEnabled(batch.subscription,batch.id)
    const hits = this.db.prepare('SELECT count(*) AS n,min(h.seq) AS first FROM hook_hits h JOIN signals s USING(seq) WHERE h.batch=?').get(batch.id)
    if (Number(hits?.n) !== batch.size) denied()
    return batch.size===1 ? Number(hits!.first) : undefined
  }

  claim(batch:Batch) {
    // A page can finish while the original Home is being read. Take the
    // latest size and deadline together, before any further asynchronous work.
    const row = this.db.prepare(`UPDATE hook_batches SET status='unknown',due=-1
      WHERE id=? AND status='pending' AND due<=? RETURNING size`).get(batch.id,Date.now())
    if (!row) return false
    batch.size = Number(row.size)
    this.notifications.grant('activity', batch.subscription)
    return true
  }

  // Only the original, unsubmitted preparation can cross this boundary.
  beginSubmission(id:number, ref:{threadId?:string;inputKey:ContinuousProgressInputReference['inputKey']}, issue:string) {
    const key = validateAgentPromptInputKey(ref.inputKey)
    if (key.kind !== 'prompt' || key.attemptId !== undefined) return denied()
    this.transaction(db => {
      if (!db.prepare(`UPDATE hook_batches SET due=0,threadId=?,agentSessionId=?,issue=?
        WHERE id=? AND status='unknown' AND due<0
          AND EXISTS (SELECT 1 FROM context_ready r WHERE r.id=hook_batches.id AND r.submission=?)`)
        .run(ref.threadId ?? null,key.agentSessionId,issue,id,key.submissionId).changes) denied()
      if (!db.prepare(`INSERT INTO hook_inputs(id,inputKey) VALUES (?,?)
        ON CONFLICT(id) DO UPDATE SET inputKey=excluded.inputKey WHERE hook_inputs.inputKey IS NULL`)
        .run(id,JSON.stringify(key)).changes) denied()
    })
    this.notifications.grant('activity', id)
  }

  submission(id:number) {
    const saved = this.db.prepare(`SELECT b.rule,b.threadId,b.agentSessionId,r.submission,r.schedule,r.at,i.inputKey
      FROM hook_batches b JOIN context_ready r USING(id) JOIN hook_inputs i USING(id) WHERE b.id=? AND b.due=0`).get(id)
    if (saved?.inputKey == null) return
    const inputKey = validateAgentPromptInputKey(JSON.parse(String(saved.inputKey)))
    if (inputKey.kind !== 'prompt' || inputKey.attemptId !== undefined || inputKey.agentSessionId !== saved.agentSessionId ||
        inputKey.submissionId !== saved.submission || saved.schedule !== saved.rule ||
        inputKey.submissionId !== moteScheduleInputOperationId(String(saved.schedule),Number(saved.at))) return denied()
    return { threadId:saved.threadId == null ? null : String(saved.threadId), agentSessionId:inputKey.agentSessionId, inputKey }
  }

  finish(id:number, status:AutomationHookExecution['status'], ref?:{threadId?:string;agentSessionId:string},issue?:string) {
    // Reading history may reconcile the same receipt. A repeated confirmation
    // must not turn a calendar refresh into another invalidation.
    const result = this.db.prepare(`UPDATE hook_batches SET status=$status,due=0,threadId=coalesce($thread,threadId),
      agentSessionId=coalesce($agent,agentSessionId),issue=$issue WHERE id=$id AND status IN ('unknown','accepted')
      AND (status IS NOT $status OR due!=0 OR threadId IS NOT coalesce($thread,threadId)
        OR agentSessionId IS NOT coalesce($agent,agentSessionId) OR issue IS NOT $issue)`)
      .run({ $status:status, $thread:ref?.threadId ?? null, $agent:ref?.agentSessionId ?? null, $issue:issue ?? null, $id:id })
    if (result.changes) this.notifications.grant('activity', id)
  }

  execution(id:number): AutomationHookExecution|undefined {
    const row = this.db.prepare('SELECT * FROM hook_batches WHERE id=?').get(id)
    if (!row) return
    const destination = row.destination ? parseAutomationConversationTarget(JSON.parse(String(row.destination)),'CONTROL_PROTOCOL_ERROR') : undefined
    const observingUntil = row.matter && this.db.prepare(`SELECT b.observingUntil FROM hook_batches b
      JOIN hook_rules r ON r.id=b.rule WHERE b.id=? AND b.rule=? AND b.revision=?
        AND json_extract(r.body,'$.revision')=b.revision AND b.status NOT IN ('cancelled','failed')`)
      .get(row.following ?? id,row.rule!,row.revision!)?.observingUntil
    return { event:row.event as Rule['event'], revision:Number(row.revision), count:Number(row.size),
      ...(Number(observingUntil)>Date.now() && (row.event!=='reaction' ||
        this.reactions.covers(String(this.db.prepare('SELECT subscription FROM context_ready WHERE id=?').get(id)?.subscription),
          Number(row.following ?? id))) && {observingUntil:Number(observingUntil)}),
      ...(row.following != null && {following:Number(row.following)}),
      status:row.status as AutomationHookExecution['status'],
      ...(destination ? {destination} : {}),
      ...(row.threadId ? {threadId:String(row.threadId)} : {}),
      ...(row.agentSessionId ? {agentSessionId:String(row.agentSessionId)} : {}),
      ...(row.issue ? {issue:String(row.issue)} : {}) }
  }
}

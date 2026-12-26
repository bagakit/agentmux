import { isDeepStrictEqual } from 'node:util'
import type { ContextChanges } from './context/changes.js'
import { sourceKey } from './context/human/sources.js'
import { matchReceipt, readMatches, type MatchRequest } from './automation-matches.js'
import { accessMatter, listMatters } from './automation-matters.js'
import { denied, type ContextPageRunner, type HookSubscription } from './context/store.js'
import { AgentMuxError, sameAutomationHookContext, type UserContextCaller, type UserContextResultMap } from '@agentmux/core'
import { canTriage } from './automation-triage.js'
import { AutomationRules, ruleSchema } from './automation-rules.js'
import type { DatabaseSync } from 'node:sqlite'
import type { AutomationHookRule, AutomationHookBucket, AutomationHookParamsMap, AutomationHookReceipt, AutomationHookResultMap,
  ContextSignal, ContextSubscription } from '@agentmux/core'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { moteTargetKey } from './mote-main-observation.js'
import type { HookOccurrence } from './automation-hooks.js'

type PersonalEvent = UserContextResultMap['context.history']['events'][number]

/** Read local evidence only. A calendar heartbeat has no hit, and an old
 * version's receipt cannot be attributed to a later edit or withdrawal. */
export function describeRecordedHooks(db: DatabaseSync, source: string, events: PersonalEvent[]) {
  if (!events.length || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hook_hits'").get()) return
  const rows = db.prepare(`SELECT v.key AS position, (
    SELECT json_group_array(json_object('receiptId',batch,'subscriptionId',subscription,'at',at,'event',event,'status',status))
    FROM (
      SELECT h.batch,h.subscription,r.at,b.event,b.status
      FROM hook_hits h INDEXED BY hook_versions
      JOIN context_ready r ON r.id=h.batch AND r.subscription=h.subscription
      JOIN hook_batches b ON b.id=h.batch
      JOIN subscriptions s ON s.id=h.subscription AND s.source=?
      WHERE h.seq=v.value ORDER BY h.batch DESC LIMIT 6
    )
  ) AS receipts FROM json_each(?) v`).all(source, JSON.stringify(events.map(event => event.sequence)))
  for (const row of rows) {
    const hooks = JSON.parse(String(row.receipts)) as NonNullable<PersonalEvent['hooks']>
    if (!hooks.length) continue
    const event = events[Number(row.position)]!
    event.hooks = hooks.slice(0, 5)
    if (hooks.length > 5) event.moreHooks = true
  }
}

type History = AutomationHookParamsMap['automation.history']
export const scopeKey = (target: MotePreferencesTarget, mote: string) => JSON.stringify([moteTargetKey(target), mote])

// The row exists exactly while enabled and holds the last observed position.
// Receipts outlive this row. Sharing the grant database keeps the read of the
// committed source position, the receipt and its deduplication in one transaction.
const latestIndex = `
  CREATE INDEX IF NOT EXISTS latest_subscription ON context_ready(subscription,id);
  CREATE INDEX IF NOT EXISTS context_ready_page ON context_ready(scope,id);`
const subscriptionWindow = 'CREATE INDEX IF NOT EXISTS context_ready_subscription_window ON context_ready(subscription,at)'
const schema = `
  CREATE TABLE IF NOT EXISTS context_hooks (
    subscription TEXT PRIMARY KEY REFERENCES subscriptions(id), through INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS context_ready (
    id INTEGER PRIMARY KEY, scope TEXT NOT NULL, at INTEGER NOT NULL, subscription TEXT NOT NULL,
    schedule TEXT NOT NULL, submission TEXT NOT NULL, through INTEGER NOT NULL,
    UNIQUE(subscription,schedule,submission));
  ${latestIndex}
  CREATE INDEX IF NOT EXISTS context_rule_latest ON context_ready(subscription,schedule,id);
  CREATE INDEX IF NOT EXISTS context_ready_window ON context_ready(scope,at);`

export class AutomationJournal {
  constructor(private readonly db: DatabaseSync,
    private readonly transaction: <T>(work: (db: DatabaseSync) => T, mode?:'read'|'write') => T,
    private readonly position: (target: MotePreferencesTarget, mote: string, id: string) =>
      { subscription: ContextSubscription; through: number },
    private readonly changes: ContextChanges,
    private readonly quotaAdmission?: ContextPageRunner) {
    // Existing journals can be read before the next rule change.
    if (this.installed()) db.exec(latestIndex)
  }

  execution(input:MatchRequest, mote:string, agent:NonNullable<UserContextCaller['agent']>|'main') {
    if (!this.rules) denied()
    return matchReceipt(this.db,input,scopeKey(input.target,mote),agent,'verify')
  }

  matters(input:AutomationHookParamsMap['automation.matters'],mote:string) {
    return this.transaction(db=>listMatters(db,scopeKey(input.target,mote),input),'read')
  }

  matter(input:AutomationHookParamsMap['automation.matter'],mote:string,agent:UserContextCaller['agent']) {
    const item=this.transaction(db=>accessMatter(db,scopeKey(input.target,mote),input,agent,(subscription,event)=>{
      const sub=this.position(input.target,mote,subscription).subscription
      const retention=db.prepare('SELECT retention FROM personal_sources WHERE source=?').get(sourceKey(sub.source))?.retention
      return !!sub.receiving && canTriage(sub,String(retention ?? 'full'),event)
    }),input.change ? 'write' : 'read')
    if (input.change) this.changes.grant('activity',item.subscriptionId)
    return item
  }

  matches(input:MatchRequest, mote:string, agent:UserContextCaller['agent']|'main',
    subscription:(id:string)=>ContextSubscription, verify?:(id:string,at:number,thread:string)=>boolean) {
    if (!this.rules) denied()
    const row = matchReceipt(this.db,input,scopeKey(input.target,mote),agent)
    if (agent && agent!=='main' && (!row.threadId || !verify?.(row.schedule,row.at,row.threadId))) denied()
    const sub=subscription(row.subscription)
    if (agent && !sub.receiving) denied()
    this.position(input.target,mote,row.subscription)
    return readMatches(this.db,input,sub)
  }

  installRules() {
    this.db.exec(schema + (this.installed() ? '' : subscriptionWindow + ';') + ruleSchema)
  }

  private installed() {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='context_hooks'").get()
  }

  get rules() {
    return this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hook_rules'").get()
      ? new AutomationRules(this.db,this.transaction,this.changes,this.quotaAdmission) : undefined
  }

  /** One indexed lookup for the exact current rule, independent of newer
   * arrivals on other rules or the recording switch on the same grant. */
  latestEvent(subscription: HookSubscription, rule: AutomationHookRule) {
    const row = this.db.prepare(`SELECT r.id,r.at,r.scope,s.mote FROM context_ready r
      JOIN subscriptions s ON s.id=r.subscription
      WHERE r.subscription=? AND r.schedule=(SELECT id FROM hook_rules WHERE subscription=? AND event=?)
      ORDER BY r.id DESC LIMIT 1`).get(subscription.subscriptionId,subscription.subscriptionId,rule.event)
    if (!row || row.scope !== scopeKey(subscription.target,String(row.mote))) return
    const id = Number(row.id), execution = this.rules?.execution(id)
    if (!execution || execution.event !== rule.event || execution.revision !== rule.revision) return
    if (!isDeepStrictEqual(execution.destination,rule.destination))
      return { at: Number(row.at), kind: 'unknown' }
    return { at: Number(row.at), kind: execution.status === 'accepted' ? 'submitted' : execution.status,
      occurrenceRef: String(id) }
  }

  /** Heartbeats use the original loop ID, while an executable rule owns a
   * separate schedule ID across all its batches. Seek the head of each ID
   * in context_rule_latest, including retired rules. Test only those heads
   * against the batch journal, even when this grant never recorded a tick. */
  latestRecording(subscription: HookSubscription) {
    const head = this.rules
      ? `WITH RECURSIVE heads(id) AS (
          SELECT (SELECT id FROM context_ready WHERE subscription=$sub ORDER BY schedule DESC,id DESC LIMIT 1)
          UNION ALL
          SELECT (SELECT id FROM context_ready WHERE subscription=$sub AND schedule<previous.schedule
                  ORDER BY schedule DESC,id DESC LIMIT 1)
          FROM heads CROSS JOIN context_ready previous USING(id)
        )
        SELECT max(heads.id) FROM heads LEFT JOIN hook_batches b USING(id) WHERE b.id IS NULL`
      : 'SELECT id FROM context_ready WHERE subscription=$sub ORDER BY id DESC LIMIT 1'
    const row = this.db.prepare(`SELECT r.id,r.at,r.scope,s.mote FROM context_ready r
      JOIN subscriptions s ON s.id=r.subscription WHERE r.id=(${head})`).get({ $sub: subscription.subscriptionId })
    if (!row || row.scope !== scopeKey(subscription.target,String(row.mote))) return
    return { at: Number(row.at), kind: 'recorded', occurrenceRef: String(row.id) }
  }

  latest(subscriptionId: string): AutomationHookReceipt | undefined {
    if (!this.installed()) return
    const row = this.db.prepare(`SELECT id,at,subscription AS subscriptionId,schedule AS scheduleId,
      submission AS submissionId,through FROM context_ready WHERE subscription=? ORDER BY id DESC LIMIT 1`)
      .get(subscriptionId) as AutomationHookReceipt | undefined
    if (!row) return
    const execution = this.rules?.execution(row.id)
    if (execution) row.execution = execution
    return row
  }

  delivery(sub: ContextSubscription, mote: string, receiving: boolean) {
    if (!this.installed()) return
    if (receiving) {
      const position = this.position(sub.target,mote,sub.subscriptionId)
      this.db.prepare('UPDATE context_hooks SET through=? WHERE subscription=?').run(position.through,sub.subscriptionId)
    }
    return this.rules?.delivery(sub.subscriptionId,receiving)
  }

  private presentation({source,scope,receiving}:HookSubscription) {
    const row = this.db.prepare('SELECT retention,display_name FROM personal_sources WHERE source=?').get(sourceKey(source))
    return {
      ...(typeof row?.display_name==='string' && {displayName:row.display_name}),
      context:{receiving:receiving !== false,read:scope?.read ?? 'full', archive:!!scope?.range,
        retention:row?.retention === 'metadata' ? 'metadata' as const : 'full' as const}
    }
  }

  list(subscriptions: HookSubscription[], supported: (adapter:string) => boolean = () => false, agent=false) {
    const enabled = this.installed() ? this.db.prepare('SELECT 1 FROM context_hooks WHERE subscription=?') : null
    const rules = this.rules
    return subscriptions.map(subscription => {
      const { subscriptionId, source, scope } = subscription
      const executable = !scope?.range && supported(source.adapterId)
      const details = agent && !subscription.receiving ? {} :
        rules?.describe(subscriptionId,executable,agent) ?? (!agent && executable ? {executable,delegated:false,rules:[]} : {})
      return { subscriptionId, source, enabled: !!enabled?.get(subscriptionId), ...details, ...(!agent && this.presentation(subscription)) }
    })
  }

  /** Only revocation withdraws both kinds of rules. Calendar recording has its own switch. */
  disable(subscriptionId: string) {
    if (this.installed()) this.db.prepare('DELETE FROM context_hooks WHERE subscription=?').run(subscriptionId)
    return this.rules?.revoke(subscriptionId)
  }

  set(params: AutomationHookParamsMap['automation.hook'], mote: string,
    canExecute: (subscription: ContextSubscription) => boolean, agent=false) {
    const { target,subscriptionId,enabled } = params
    let cancelled = false, changed = false
    const saved = this.transaction(db => {
      const { subscription, through } = this.position(target, mote, subscriptionId)
      if (agent && (!subscription.receiving || params.expectedContext)) denied()
      const presentation = agent ? undefined : this.presentation(subscription)
      const context = presentation?.context
      if (params.expectedContext && !sameAutomationHookContext(params.expectedContext, context))
        throw new AgentMuxError('Review the subscription. Its receiving or access settings changed.', 'INVALID_CONTROL_REQUEST')
      const executable = canExecute(subscription)
      if (params.followUp) {
        const rules = this.rules
        if (!rules || !subscription.receiving || params.followUp.action==='renew' && !executable) denied()
        rules.followUp(subscription,params.followUp,agent)
        cancelled = true
      } else if (params.rule || params.delegated !== undefined) {
        if (params.rule?.triage && (agent || !context || enabled && !canTriage(subscription,context.retention,params.rule.event))) denied()
        this.installRules()
        cancelled = this.rules!.configure(params,executable,agent,subscription.receiving)
        changed = true
      } else {
        if (enabled) {
          if (!this.installed()) db.exec(schema + subscriptionWindow)
          changed = !!db.prepare('INSERT INTO context_hooks VALUES (?,?) ON CONFLICT(subscription) DO NOTHING').run(subscriptionId, through).changes
        } else if (this.installed()) changed = !!db.prepare('DELETE FROM context_hooks WHERE subscription=?').run(subscriptionId).changes
      }
      const recording = this.installed() && !!db.prepare('SELECT 1 FROM context_hooks WHERE subscription=?').get(subscriptionId)
      return { subscriptionId, source: subscription.source, enabled: recording, ...presentation,
        ...this.rules?.describe(subscriptionId,executable,agent) ?? (!agent && executable ? {executable,delegated:false,rules:[]} : {}) }
    })
    const grant = { target, subscriptionId, source: saved.source }
    if (changed) this.changes.grant('hook', grant)
    if (cancelled) this.changes.grant('activity', grant)
    return saved
  }

  record(sub: ContextSubscription, mote: string, tick: HookOccurrence) {
    if (!this.installed()) return
    const { target, subscriptionId, deliveryRevision } = sub
    const recorded = this.transaction(db => {
      const gate = db.prepare('SELECT receiving,revision FROM context_delivery WHERE subscription=?').get(subscriptionId)
      if (gate && (!gate.receiving || gate.revision !== deliveryRevision)) return
      const hook = db.prepare('SELECT through FROM context_hooks WHERE subscription=?').get(subscriptionId)
      if (!hook) return
      const { through, subscription } = this.position(target, mote, subscriptionId)
      if (through <= subscription.reviewed || through <= Number(hook.through)) return
      const inserted = db.prepare(`INSERT INTO context_ready(scope,at,subscription,schedule,submission,through)
        VALUES (?,?,?,?,?,?) ON CONFLICT(subscription,schedule,submission) DO NOTHING`)
        .run(scopeKey(target, mote), Date.now(), subscriptionId, tick.scheduleId, tick.submissionId, through)
      if (inserted.changes) db.prepare('UPDATE context_hooks SET through=? WHERE subscription=?').run(through, subscriptionId)
      return inserted.changes
    })
    if (recorded) this.changes.grant('activity', sub)
  }

  history({ target, from, to, bucketStarts, before, subscriptionId, limit = 20 }: History, mote: string): AutomationHookResultMap['automation.history'] {
    const buckets: AutomationHookBucket[] = []
    if (!this.installed()) return { events: [], next: null, buckets }
    const db = this.db, scope = scopeKey(target, mote)
    if (bucketStarts) {
      // The calendar supplies the civil boundaries. Aggregate in the index without materializing receipts.
      const read = db.prepare(`SELECT count(*) AS count, min(at) AS firstAt, max(at) AS lastAt
        FROM context_ready WHERE scope=? AND at>=? AND at<?`)
      for (const [i, start] of bucketStarts.entries()) {
        const row = read.get(scope, start, bucketStarts[i+1] ?? to)!
        if (row.count) buckets.push({ from: start, count: Number(row.count), firstAt: Number(row.firstAt), lastAt: Number(row.lastAt) })
      }
      return { events: [], next: null, buckets }
    }
    // Dense windows and refreshes anchored at an earlier ID need at most one
    // indexed page. For a sparse window, switch to its time index rather than
    // walking unrelated history. Receipt IDs need not follow wall-clock order.
    const select = `SELECT id, at, subscription AS subscriptionId, schedule AS scheduleId,
      submission AS submissionId, through FROM context_ready`
    const cursor = before ?? Number.MAX_SAFE_INTEGER
    if (subscriptionId !== undefined && !db.prepare('SELECT 1 FROM subscriptions WHERE id=? AND target=? AND mote=?')
      .get(subscriptionId, moteTargetKey(target), mote)) return { events: [], next: null, buckets }
    const filter = subscriptionId === undefined
      ? { page: 'context_ready_page', window: 'context_ready_window', where: 'scope=?', args: [scope] }
      : { page: 'latest_subscription', window: 'context_ready_subscription_window', where: 'subscription=? AND scope=?', args: [subscriptionId,scope] }
    const recent = db.prepare(`${select} INDEXED BY ${filter.page}
      WHERE ${filter.where} AND id<? ORDER BY id DESC LIMIT ?`).all(...filter.args,cursor,limit+1) as unknown as AutomationHookReceipt[]
    let rows = recent.filter(event=>event.at>=from && event.at<to)
    if (recent.length>limit && rows.length<=limit) {
      if (subscriptionId !== undefined) db.exec(subscriptionWindow)
      const remaining = db.prepare(`${select} INDEXED BY ${filter.window}
        WHERE ${filter.where} AND at>=? AND at<? AND id<? ORDER BY id DESC LIMIT ?`)
        .all(...filter.args,from,to,recent.at(-1)!.id,limit+1-rows.length) as unknown as AutomationHookReceipt[]
      rows = rows.concat(remaining)
    }
    const events = rows.slice(0, limit)
    const rules = this.rules
    if (rules) for (const event of events) {
      const execution = rules.execution(event.id)
      if (execution) event.execution = execution
    }
    return { events, next: rows.length > limit ? events.at(-1)!.id : null, buckets }
  }
}

import type { DatabaseSync } from 'node:sqlite'
import type { AutomationHookBucket, AutomationHookParamsMap, AutomationHookReceipt, AutomationHookResultMap,
  ContextSource, ContextSubscription } from '@agentmux/core'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { moteTargetKey } from './mote-main-observation.js'
import type { HookOccurrence } from './automation-hooks.js'

type History = AutomationHookParamsMap['automation.history']
const scopeKey = (target: MotePreferencesTarget, mote: string) => JSON.stringify([moteTargetKey(target), mote])

// The row exists exactly while enabled and holds the last observed position.
// Receipts outlive this row. Sharing the grant database keeps the read of the
// committed source position, the receipt and its deduplication in one transaction.
const schema = `
  CREATE TABLE IF NOT EXISTS context_hooks (
    subscription TEXT PRIMARY KEY REFERENCES subscriptions(id), through INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS context_ready (
    id INTEGER PRIMARY KEY, scope TEXT NOT NULL, at INTEGER NOT NULL, subscription TEXT NOT NULL,
    schedule TEXT NOT NULL, submission TEXT NOT NULL, through INTEGER NOT NULL,
    UNIQUE(subscription,schedule,submission));
  CREATE INDEX IF NOT EXISTS context_ready_window ON context_ready(scope,at);`

export class AutomationJournal {
  constructor(private readonly db: DatabaseSync,
    private readonly transaction: <T>(work: (db: DatabaseSync) => T) => T,
    private readonly position: (target: MotePreferencesTarget, mote: string, id: string) =>
      { source: ContextSource; reviewed: number; through: number }) {}

  private installed() {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='context_hooks'").get()
  }

  list(subscriptions: ContextSubscription[]) {
    const enabled = this.installed() ? this.db.prepare('SELECT 1 FROM context_hooks WHERE subscription=?') : null
    return subscriptions.map(({ subscriptionId, source }) => ({ subscriptionId, source, enabled: !!enabled?.get(subscriptionId) }))
  }

  /** Also called inside the original subscription revocation transaction. Keep confirmed history. */
  disable(subscriptionId: string) {
    if (this.installed()) this.db.prepare('DELETE FROM context_hooks WHERE subscription=?').run(subscriptionId)
  }

  set({ target, subscriptionId, enabled }: AutomationHookParamsMap['automation.hook'], mote: string) {
    return this.transaction(db => {
      const { source, through } = this.position(target, mote, subscriptionId)
      if (enabled) {
        if (!this.installed()) db.exec(schema)
        db.prepare('INSERT INTO context_hooks VALUES (?,?) ON CONFLICT(subscription) DO NOTHING').run(subscriptionId, through)
      } else this.disable(subscriptionId)
      return { subscriptionId, source, enabled }
    })
  }

  record({ target, subscriptionId }: ContextSubscription, mote: string, tick: HookOccurrence) {
    if (!this.installed()) return
    this.transaction(db => {
      const hook = db.prepare('SELECT through FROM context_hooks WHERE subscription=?').get(subscriptionId)
      if (!hook) return
      const { through, reviewed } = this.position(target, mote, subscriptionId)
      if (through <= reviewed || through <= Number(hook.through)) return
      const inserted = db.prepare(`INSERT INTO context_ready(scope,at,subscription,schedule,submission,through)
        VALUES (?,?,?,?,?,?) ON CONFLICT(subscription,schedule,submission) DO NOTHING`)
        .run(scopeKey(target, mote), Date.now(), subscriptionId, tick.scheduleId, tick.submissionId, through)
      if (inserted.changes) db.prepare('UPDATE context_hooks SET through=? WHERE subscription=?').run(through, subscriptionId)
    })
  }

  history({ target, from, to, bucketStarts, before, limit = 20 }: History, mote: string): AutomationHookResultMap['automation.history'] {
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
    const rows = db.prepare(`SELECT id, at, subscription AS subscriptionId, schedule AS scheduleId,
      submission AS submissionId, through FROM context_ready INDEXED BY context_ready_window
      WHERE scope=? AND at>=? AND at<? AND id<? ORDER BY id DESC LIMIT ?`)
      .all(scope, from, to, before ?? Number.MAX_SAFE_INTEGER, limit + 1) as AutomationHookReceipt[]
    const events = rows.slice(0, limit)
    return { events, next: rows.length > limit ? events.at(-1)!.id : null, buckets }
  }
}

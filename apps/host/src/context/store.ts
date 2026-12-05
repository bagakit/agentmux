import { DatabaseSync } from 'node:sqlite'
import { chmodSync, statSync } from 'node:fs'
import { AgentMuxError, type ContextActionReceipt, type ContextSignal, type ContextSource,
  type ContextSubscription, type UserContextParamsMap } from '@agentmux/core'
import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { moteTargetKey as targetKey } from '../mote-main-observation.js'
import { AutomationJournal } from '../automation-hook-journal.js'

import { sourceKey, personalSchema, PersonalSources, type Collection } from './human/sources.js'
import { appendSignals, inRange, sharedOnly, summaries } from './human/signals.js'

type Grant = UserContextParamsMap['context.subscribe']
type Approval = UserContextParamsMap['context.approve']

const conflict = () => { throw new AgentMuxError('Keep the original subscription, user channel and operation. Inspect its original receipt.', 'INVALID_CONTROL_REQUEST') }
export function denied(): never {
  throw new AgentMuxError('Use an active subscription for this exact Mote. Grants and action approvals require the local user.', 'CONTROL_PERMISSION_DENIED')
}

/** One local owner. Channel checkpoints and consumer marks have different keys and commit boundaries. */
export class ContextStore {
  private database?: DatabaseSync
  private closed = false
  private personal?: PersonalSources
  get sources() { return this.personal ??= new PersonalSources(this.db, this.transaction.bind(this)) }
  private journal?: AutomationJournal
  get hooks() {
    return this.journal ??= new AutomationJournal(this.db, this.transaction.bind(this), this.position.bind(this))
  }
  constructor(private readonly path: string) {}
  close() { this.closed = true; this.database?.close() }
  get exists() { return !!this.database || !!statSync(this.path,{throwIfNoEntry:false}) }
  private get db() {
    if (this.closed) throw new AgentMuxError('Reopen the original User Context owner.', 'CONTROL_UNAVAILABLE')
    if (this.database) return this.database
    const db = new DatabaseSync(this.path)
    try {
      if (this.path !== ':memory:') chmodSync(this.path, 0o600)
      db.exec(`
        CREATE TABLE IF NOT EXISTS channels (
          source TEXT PRIMARY KEY, cursor TEXT, collected INTEGER, more INTEGER NOT NULL DEFAULT 0, issue TEXT);
        CREATE TABLE IF NOT EXISTS subscriptions (
          id TEXT PRIMARY KEY, target TEXT NOT NULL, mote TEXT NOT NULL, source TEXT NOT NULL REFERENCES channels(source),
          grant_json TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, reviewed INTEGER NOT NULL DEFAULT 0);
        CREATE INDEX IF NOT EXISTS by_mote ON subscriptions(target,mote,active,id);
        CREATE UNIQUE INDEX IF NOT EXISTS one_active ON subscriptions(target,mote,source) WHERE active=1;
        CREATE TABLE IF NOT EXISTS signals (
          seq INTEGER PRIMARY KEY, source TEXT NOT NULL REFERENCES channels(source), native TEXT NOT NULL,
          data TEXT NOT NULL, UNIQUE(source,native));
        CREATE INDEX IF NOT EXISTS by_channel ON signals(source,seq);
        ${personalSchema}
        CREATE TABLE IF NOT EXISTS actions (
          id TEXT PRIMARY KEY, subscription TEXT NOT NULL REFERENCES subscriptions(id), body TEXT NOT NULL,
          status TEXT NOT NULL, message TEXT);
        CREATE INDEX IF NOT EXISTS by_subscription ON actions(subscription,status);
      `)
    } catch (error) { db.close(); throw error }
    this.database = db
    return db
  }
  private transaction<T>(write: (db: DatabaseSync) => T): T {
    const db = this.db
    db.exec('BEGIN IMMEDIATE')
    try { const result = write(db); db.exec('COMMIT'); return result }
    catch (error) { if (db.isTransaction) db.exec('ROLLBACK'); throw error }
  }
  grant(input: Grant, mote: string) {
    const source = sourceKey(input.source), target = targetKey(input.target)
    this.transaction(db => {
      const prior = db.prepare('SELECT source,target,mote FROM subscriptions WHERE id=?').get(input.subscriptionId)
      if (prior) {
        if (prior.source !== source || prior.target !== target || prior.mote !== mote) conflict()
        return // Retrying a grant cannot resurrect a revoked subscription.
      }
      if (db.prepare('SELECT 1 FROM subscriptions WHERE target=? AND mote=? AND source=? AND active=1').get(target,mote,source)) conflict()
      db.prepare('INSERT OR IGNORE INTO channels(source) VALUES (?)').run(source)
      db.prepare('INSERT INTO subscriptions(id,target,mote,source,grant_json) VALUES (?,?,?,?,?)')
        .run(input.subscriptionId,target,mote,source,JSON.stringify(input))
    })
    return this.get(input.subscriptionId).subscription
  }
  revoke(id: string) {
    this.transaction(db => {
      db.prepare('UPDATE subscriptions SET active=0 WHERE id=?').run(id)
      db.prepare("UPDATE actions SET status='revoked' WHERE subscription=? AND status='approved'").run(id)
      this.hooks.disable(id)
    })
    return this.get(id).subscription
  }
  get(id: string) {
    const row = this.db.prepare(`SELECT s.grant_json,s.mote,s.active,s.reviewed,c.collected,c.more,c.issue,c.cursor,
      EXISTS(SELECT 1 FROM signals AS signals WHERE source=s.source AND seq>s.reviewed AND ${sharedOnly}) AS pending
      FROM subscriptions s JOIN channels c USING(source) WHERE s.id=?`).get(id)
    if (!row) denied()
    const subscription: ContextSubscription = { ...JSON.parse(String(row.grant_json)), active: !!row.active, reviewed: Number(row.reviewed),
      pending: !!row.pending, collectedAt: row.collected as number | null, more: !!row.more, issue: row.issue as string | null }
    return { subscription, cursor: row.cursor as string | null, mote: String(row.mote) }
  }
  hasSubscriptions(target: MotePreferencesTarget) {
    if (!this.exists) return false
    return !!this.db.prepare('SELECT 1 FROM subscriptions WHERE target=? AND active=1 LIMIT 1').get(targetKey(target))
  }
  /** The original grant and last committed position. No message body or native cursor leaves Context. */
  private position(target: MotePreferencesTarget, mote: string, id: string) {
    const { subscription, mote: original } = this.get(id)
    if (!subscription.active || mote !== original || !sameMotePreferencesTarget(subscription.target, target)) denied()
    const row = this.db.prepare(`SELECT MAX(seq) AS last FROM signals WHERE source=? AND ${sharedOnly}`).get(sourceKey(subscription.source))
    return { source: subscription.source, reviewed: subscription.reviewed, through: Number(row?.last ?? 0) }
  }
  list(target: MotePreferencesTarget, mote: string, after = '') {
    const ids = this.db.prepare('SELECT id FROM subscriptions WHERE target=? AND mote=? AND active=1 AND id>? ORDER BY id LIMIT 51')
      .all(targetKey(target),mote,after)
    const subscriptions = ids.slice(0,50).map(row => this.get(String(row.id)).subscription)
    return { subscriptions, next: ids.length > 50 ? subscriptions.at(-1)!.subscriptionId : null }
  }
  /** Save an uncommitted first window before I/O. Reopening cannot slide it past missed messages. */
  begin(source: ContextSource, cursor: string) {
    if (!this.db.prepare('UPDATE channels SET cursor=? WHERE source=? AND cursor IS NULL')
      .run(cursor,sourceKey(source)).changes) conflict()
  }
  fail(source: ContextSource, cursor: string | null) {
    this.db.prepare('UPDATE channels SET issue=? WHERE source=? AND cursor IS ?')
      .run('Collection unconfirmed. Check the original account and channel permissions, then retry context sync.',sourceKey(source),cursor)
  }
  append(access: Collection, prior: string | null, page: { cursor: string; events: ContextSignal[]; more: boolean }) {
    const key = sourceKey(access.source)
    this.transaction(db => {
      if ('generation' in access) {
        this.sources.access(access.source, access.generation)
        this.sources.commit(access.source,prior,page)
      } else {
        if (!this.get(access.subscriptionId).subscription.active) denied()
        if (!db.prepare('UPDATE channels SET cursor=?,collected=?,more=?,issue=NULL WHERE source=? AND cursor IS ?')
          .run(page.cursor,Date.now(),Number(page.more),key,prior).changes) conflict()
      }
      appendSignals(db,key,access,page.events)
    })
  }
  history({ source, range, after = 0, limit = 10 }: UserContextParamsMap['context.history']) {
    this.sources.info(source)
    const filter = inRange(range)
    const rows = this.db.prepare(`SELECT seq,data FROM signals WHERE source=? AND seq>?${filter.condition} ORDER BY seq LIMIT ?`)
      .all(sourceKey(source),after,...filter.args,limit+1)
    return { source, ...summaries(rows,limit) }
  }
  item({ source, sequence }: UserContextParamsMap['context.item']) {
    this.sources.info(source)
    const row = this.db.prepare('SELECT data FROM signals WHERE source=? AND seq=?').get(sourceKey(source),sequence)
    if (!row) throw new AgentMuxError('Read the current item from context history on this source.', 'INVALID_CONTROL_REQUEST')
    return { source, sequence, event: JSON.parse(String(row.data)) as ContextSignal }
  }
  events(subscription: ContextSubscription, after = subscription.reviewed, limit = 10) {
    const rows = this.db.prepare(`SELECT seq,data FROM signals WHERE source=? AND seq>? AND ${sharedOnly} ORDER BY seq LIMIT ?`)
      .all(sourceKey(subscription.source),after,limit+1)
    return { subscription, ...summaries(rows,limit) }
  }
  read(subscription: ContextSubscription, sequence: number) {
    const row = this.db.prepare(`SELECT data FROM signals WHERE source=? AND seq=? AND ${sharedOnly}`).get(sourceKey(subscription.source),sequence)
    if (!row) denied()
    return { subscriptionId: subscription.subscriptionId, source: subscription.source, sequence, event: JSON.parse(String(row.data)) as ContextSignal }
  }
  review(sub: ContextSubscription, sequence: number) {
    this.read(sub,sequence)
    this.db.prepare('UPDATE subscriptions SET reviewed=? WHERE id=? AND active=1 AND reviewed<?').run(sequence,sub.subscriptionId,sequence)
    return this.get(sub.subscriptionId).subscription
  }
  approve(sub: ContextSubscription, request: Approval) {
    if (sourceKey(request.source) !== sourceKey(sub.source)) conflict()
    this.db.prepare("INSERT OR IGNORE INTO actions(id,subscription,body,status) VALUES (?,?,?,'approved')")
      .run(request.operationId,sub.subscriptionId,request.text)
    const receipt = this.action(sub,request.operationId)
    if (receipt.text !== request.text) conflict()
    return receipt
  }
  action(sub: ContextSubscription, operationId: string): ContextActionReceipt {
    const row = this.db.prepare('SELECT body,status,message FROM actions WHERE id=? AND subscription=?').get(operationId,sub.subscriptionId)
    if (!row) denied()
    return { subscriptionId: sub.subscriptionId, operationId, source: sub.source, text: String(row.body),
      status: row.status as ContextActionReceipt['status'], messageId: row.message as string | null }
  }
  claim(sub: ContextSubscription, operationId: string) {
    return this.db.prepare(`UPDATE actions SET status='unknown' WHERE id=? AND subscription=? AND status='approved'
      AND EXISTS(SELECT 1 FROM subscriptions WHERE id=? AND active=1)`).run(operationId,sub.subscriptionId,sub.subscriptionId).changes === 1
  }
  sent(sub: ContextSubscription, operationId: string, messageId: string) {
    this.db.prepare("UPDATE actions SET status='sent',message=? WHERE id=? AND subscription=? AND status='unknown'")
      .run(messageId,operationId,sub.subscriptionId)
  }
}

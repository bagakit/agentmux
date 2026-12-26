import { setImmediate as yieldToHost } from 'node:timers/promises'
import { indexVersions } from './human/message-versions-index.js'
import { historyChanges } from './human/history-changes.js'
import { messageVersions } from './human/message-versions.js'
import { advanceScan, scanPosition, scanReceipt } from './mote/scan.js'
import { ContextChanges } from './changes.js'
import { linkPersonal, resolvePersonalLink, unavailableLink } from './human/links.js'
import { query, around, type NativeAccount } from './human/query.js'
import { checkSearchHit, searchHistory, searchSchema } from './human/search.js'
import { contextPreview, resolutionWitness, resolveContext } from './mote/resolve.js'
import { DatabaseSync } from 'node:sqlite'
import { chmodSync, lstatSync, statSync } from 'node:fs'
import { beginContextSchema, contextIdentity, identityPath, publishIdentity, readIdentity } from './storage-identity.js'
import { randomUUID } from 'node:crypto'
import { AgentMuxError, type ContextActionReceipt, type ContextMessagePart, type ContextSignal, type ContextSource,
  type ContextSubscription, type UserContextCaller, type UserContextChannel, type UserContextResultMap, type UserContextParamsMap } from '@agentmux/core'
import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { moteTargetKey as targetKey } from '../mote-main-observation.js'
import { IntakeStore, intakeSchema } from '../automation-intake.js'
import { hookFactSchema, restoreHookPreparations } from '../automation-rules.js'
import { AutomationJournal, describeRecordedHooks } from '../automation-hook-journal.js'
import { claimScheduledTopic, commitScheduledTopic, delayScheduledTopics, lastSequence, nextTopic, rememberAddedTopics } from './human/topic-progress.js'
import { PersonalPeople } from './human/people.js'
import { PersonalMessageExtras } from './human/message-extras.js'
import { PersonalMediaFiles } from './human/media-files.js'
import { PersonalImagePreviews } from './human/image-previews.js'
import { ConversationAvatars } from './human/conversation-avatars.js'
import { prepareCheckBackoff } from './human/check-progress.js'
import { sourceConflict, sourceKey, personalSchema, PersonalSources, type Collection } from './human/sources.js'
import { type AddedTopic, appendSignals, personalDisplay, personalSignal, prepareReplyIndexes, publicSignal, signalSchema, visibility, visibleSequence, historyPage } from './human/signals.js'

type TopicRequest = { source: ContextSource; anchor: number; expectedRevision: string; scheduled?: true }
type Project = (adapterId: string, event: ContextSignal) => ContextMessagePart[] | undefined
type TopicPosition = { id: string; threadId: string; cursor: string | null; generation: string | null; sourceGeneration: number }
type Grant = UserContextParamsMap['context.subscribe']
export type HookSubscription = Pick<ContextSubscription, 'subscriptionId' | 'target' | 'source' | 'scope' | 'active' | 'receiving' | 'deliveryRevision'>
type Approval = UserContextParamsMap['context.approve']
export const contextQuotaIssue = 'Context storage quota reached. New facts remain pending until the configured quota is reviewed.'

export { CONTEXT_STORAGE_APPLICATION_ID, CONTEXT_STORAGE_SCHEMA_VERSION } from './storage-identity.js'

export type ContextStorageInspection = {
  pageCount: number
  pageSize: number
  freelistPages: number
  bytes: number
  quotaBytes: number | null
  overQuota: boolean
  retention: 'all-context-facts'
  facts: { signals: number; personalSignals: number; pastSignals: number; subscriptions: number; actions: number; deliveries: number }
}

export type ContextQuotaAdmission = {
  events: ContextSignal[]
  advance: boolean
  issue?: string
}

export type ContextPageRunner = (
  db: DatabaseSync,
  events: ContextSignal[],
  writePage: (events: ContextSignal[]) => void,
  writeRetractions: (events: ContextSignal[]) => void
) => ContextQuotaAdmission

const conflict = () => { throw new AgentMuxError('Keep the original subscription, user channel and operation. Inspect its original receipt.', 'INVALID_CONTROL_REQUEST') }
export function denied(): never {
  throw new AgentMuxError('Use an active subscription for this exact Mote. Grants and action approvals require the local user.', 'CONTROL_PERMISSION_DENIED')
}

// List grants using the same clock as the final read check. A delayed cleanup
// must not bring an expired subscription back into the UI or the Main inbox.
const unexpired = ' AND NOT EXISTS (SELECT 1 FROM hook_intake_sources i WHERE i.subscription=subscriptions.id AND i.expires<=?)'

/** One local owner. Channel checkpoints and consumer marks have different keys and commit boundaries. */
export class ContextStore {
  private database?: DatabaseSync
  private searchReady = false
  readonly changes = new ContextChanges(() => this.db)
  private readonly stop = new AbortController()
  private originals?: PersonalMediaFiles
  get supportsMediaArchive() { return this.quotaBytes === undefined && this.path !== ':memory:' }
  get mediaDatabase() { return this.supportsMediaArchive ? this.db : undefined }
  get mediaFiles() {
    const db = this.mediaDatabase
    if (db) return this.originals ??= new PersonalMediaFiles(db, this.path)
    return undefined
  }
  private previews?: PersonalImagePreviews
  get images() {
    if (this.quotaBytes !== undefined) return undefined
    return this.previews ??= new PersonalImagePreviews(this.db)
  }
  private thumbnails?: ConversationAvatars
  get avatars() { return this.thumbnails ??= new ConversationAvatars(this.db, this.sources, this.signal, this.quotaBytes) }
  private participants?: PersonalPeople
  get people() { return this.participants ??= new PersonalPeople(this.db, this.sources, this.signal, this.quotaBytes) }
  private messageArchive?: PersonalMessageExtras
  get extras() { return this.messageArchive ??= new PersonalMessageExtras(this.db, this.sources, this.signal, this.quotaBytes) }
  private personal?: PersonalSources
  get sources() { return this.personal ??= new PersonalSources(this.db, this.transaction.bind(this), this.changes) }
  private discovery?: IntakeStore
  get intake() { return this.discovery ??= new IntakeStore(this.db,this.transaction.bind(this),this.changes) }
  private journal?: AutomationJournal
  get hooks() {
    return this.journal ??= new AutomationJournal(this.db, this.transaction.bind(this), this.position.bind(this), this.changes,
      this.quotaBytes === undefined ? undefined : this.runContextPage.bind(this))
  }
  constructor(private readonly path: string, private readonly quotaBytes?: number) {}
  get signal() { return this.stop.signal }
  close() {
    this.stop.abort(new AgentMuxError('Reopen the original User Context owner.', 'CONTROL_UNAVAILABLE'))
    this.changes.close(this.signal.reason)
    this.originals?.close()
    this.database?.close()
  }
  get exists() { return !!this.database || !!statSync(this.path,{throwIfNoEntry:false}) || !!statSync(identityPath(this.path),{throwIfNoEntry:false}) }
  private get db() {
    this.signal.throwIfAborted()
    if (this.database) return this.database
    if (this.path !== ':memory:' && lstatSync(identityPath(this.path),{throwIfNoEntry:false}) && !statSync(this.path,{throwIfNoEntry:false})?.isFile())
      throw new AgentMuxError('The original User Context database is missing. Preserve its identity and restore the database before reopening it.', 'CONTROL_UNAVAILABLE')
    const db = new DatabaseSync(this.path)
    try {
      if (this.path !== ':memory:') {
        chmodSync(this.path, 0o600)
        db.exec('PRAGMA busy_timeout = 0; PRAGMA journal_mode = DELETE; PRAGMA synchronous = EXTRA; PRAGMA foreign_keys = ON')
      }
      const creating = beginContextSchema(db, this.path)
      db.exec(`
        CREATE TABLE IF NOT EXISTS channels (
          source TEXT PRIMARY KEY, cursor TEXT, collected INTEGER, more INTEGER NOT NULL DEFAULT 0, issue TEXT);
        CREATE TABLE IF NOT EXISTS subscriptions (
          id TEXT PRIMARY KEY, target TEXT NOT NULL, mote TEXT NOT NULL, source TEXT NOT NULL REFERENCES channels(source),
          grant_json TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, reviewed INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS context_scans (
          subscription TEXT NOT NULL REFERENCES subscriptions(id), stream TEXT NOT NULL,
          through INTEGER NOT NULL, version TEXT NOT NULL, PRIMARY KEY(subscription,stream)) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS context_delivery (
          subscription TEXT PRIMARY KEY REFERENCES subscriptions(id), receiving INTEGER NOT NULL, revision INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS shared_grants ON subscriptions(id) WHERE active=1;
        CREATE INDEX IF NOT EXISTS sharing_by_source ON subscriptions(source,id) WHERE active=1;
        CREATE INDEX IF NOT EXISTS by_mote ON subscriptions(target,mote,active,id);
        CREATE UNIQUE INDEX IF NOT EXISTS one_active ON subscriptions(target,mote,source) WHERE active=1;
        CREATE TABLE IF NOT EXISTS signals (
          seq INTEGER PRIMARY KEY, source TEXT NOT NULL REFERENCES channels(source), native TEXT NOT NULL,
          data TEXT NOT NULL, UNIQUE(source,native));
        CREATE INDEX IF NOT EXISTS by_channel ON signals(source,seq);
        ${personalSchema}
        ${intakeSchema}
        ${signalSchema}
        CREATE TRIGGER IF NOT EXISTS retire_mention_bindings AFTER UPDATE OF enabled,retention ON personal_sources
          WHEN new.enabled=0 OR new.retention!='full' BEGIN
            DELETE FROM personal_mention_bindings WHERE source=new.source;
          END;
        CREATE TABLE IF NOT EXISTS actions (
          id TEXT PRIMARY KEY, subscription TEXT NOT NULL REFERENCES subscriptions(id), body TEXT NOT NULL,
          status TEXT NOT NULL, message TEXT);
        CREATE INDEX IF NOT EXISTS by_subscription ON actions(subscription,status);
        CREATE TABLE IF NOT EXISTS disclosures (
          operation TEXT PRIMARY KEY REFERENCES actions(id), origin TEXT NOT NULL REFERENCES subscriptions(id), seq INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS by_origin ON disclosures(origin);
      `)
      prepareCheckBackoff(db)
      if (!db.prepare("SELECT 1 FROM pragma_table_info('personal_sources') WHERE name='requires_confirmation'").get())
        db.exec('ALTER TABLE personal_sources ADD COLUMN requires_confirmation INTEGER NOT NULL DEFAULT 0')
      if (!db.prepare("SELECT 1 FROM pragma_table_info('personal_sources') WHERE name='display_name'").get())
        db.exec('ALTER TABLE personal_sources ADD COLUMN display_name TEXT')
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='context_ready'").get())
        db.exec('CREATE INDEX IF NOT EXISTS latest_subscription ON context_ready(subscription,id)')
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hook_hits'").get()) {
        db.exec(hookFactSchema)
        restoreHookPreparations(db)
      }
      if (creating) publishIdentity(this.path, creating)
      db.exec('COMMIT')
    } catch (error) { db.close(); throw error }
    this.database = db
    // Existing private files can have pending removals after a previous interruption.
    try {
      if (this.path !== ':memory:' && db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='personal_media_files'").get()) {
        this.originals = new PersonalMediaFiles(db, this.path)
        this.originals.cleanup(true)
      }
    } catch { /* An optional cleanup probe cannot block the archive. */ }
    return db
  }
  private transaction<T>(work: (db: DatabaseSync) => T, mode: 'read' | 'write' = 'write'): T {
    const db = this.db
    db.exec(mode === 'read' ? 'BEGIN' : 'BEGIN IMMEDIATE')
    try {
      const result = work(db)
      db.exec('COMMIT')
      if (mode === 'write') this.originals?.cleanup()
      return result
    }
    catch (error) { if (db.isTransaction) db.exec('ROLLBACK'); throw error }
  }
  private storageBytes(db = this.db) {
    const pageSize = Number(db.prepare('PRAGMA page_size').get()?.page_size ?? 0)
    const pageCount = Number(db.prepare('PRAGMA page_count').get()?.page_count ?? 0)
    return pageSize * pageCount
  }
  withinQuota(db: DatabaseSync) {
    return this.quotaBytes === undefined || this.storageBytes(db) <= this.quotaBytes
  }
  admitContextPage(db: DatabaseSync, events: ContextSignal[]): ContextQuotaAdmission {
    const overQuota = this.quotaBytes !== undefined && this.storageBytes(db) > this.quotaBytes
    if (!overQuota) return { events, advance: true }
    const retractions = events.filter(event => event.deleted)
    return retractions.length === events.length
      ? { events: retractions, advance: true }
      : { events: retractions, advance: false, issue: contextQuotaIssue }
  }
  runContextPage(db: DatabaseSync, events: ContextSignal[],
    writePage: (events: ContextSignal[]) => void,
    writeRetractions: (events: ContextSignal[]) => void) {
    const admission = this.admitContextPage(db,events)
    if (admission.events.length !== events.length || !admission.advance) {
      if (admission.events.length) writeRetractions(admission.events)
      return admission
    }
    if (!events.length || events.every(event => event.deleted) || this.quotaBytes === undefined) {
      writePage(events)
      return admission
    }
    db.exec('SAVEPOINT context_quota_page')
    let fits = false
    try {
      writePage(events)
      fits = this.storageBytes(db) <= this.quotaBytes
    } catch (error) {
      db.exec('ROLLBACK TO context_quota_page')
      db.exec('RELEASE context_quota_page')
      throw error
    }
    if (fits) {
      db.exec('RELEASE context_quota_page')
      return admission
    }
    db.exec('ROLLBACK TO context_quota_page')
    db.exec('RELEASE context_quota_page')
    const retractions = events.filter(event => event.deleted)
    if (retractions.length) writeRetractions(retractions)
    return { events: retractions, advance: false, issue: contextQuotaIssue }
  }
  inspectStorage(quotaBytes = this.quotaBytes): ContextStorageInspection {
    const db = this.db
    const pageSize = Number(db.prepare('PRAGMA page_size').get()?.page_size ?? 0)
    const pageCount = Number(db.prepare('PRAGMA page_count').get()?.page_count ?? 0)
    const freelistPages = Number(db.prepare('PRAGMA freelist_count').get()?.freelist_count ?? 0)
    const count = (table: string) => Number(db.prepare(`SELECT count(*) AS count FROM ${table}`).get()?.count ?? 0)
    const bytes = pageSize * pageCount
    return {
      pageCount, pageSize, freelistPages, bytes, quotaBytes: quotaBytes ?? null, overQuota: quotaBytes !== undefined && bytes > quotaBytes, retention: 'all-context-facts',
      facts: {
        signals: count('signals'), personalSignals: count('personal_signals'), pastSignals: count('past_signals'),
        subscriptions: count('subscriptions'), actions: count('actions'), deliveries: count('context_delivery')
      }
    }
  }
  ensureStorageQuota(quotaBytes = this.quotaBytes) {
    const inspection = this.inspectStorage(quotaBytes)
    if (inspection.overQuota)
      throw new AgentMuxError('Human Context storage is over quota. Keep the original facts and perform an explicit retention review before collecting more data.', 'CONTEXT_STORAGE_QUOTA_EXCEEDED')
    return inspection
  }
  compactStorage() {
    const before = this.inspectStorage()
    this.db.exec('VACUUM')
    return { before, after: this.inspectStorage() }
  }
  // Accelerate reverse references only after the original write has committed.
  // Failure leaves the bounded reader available until a later write can retry.
  private replyIndexRoom = 0
  private prepareReplies(key: string) {
    const db = this.db, quota = this.quotaBytes
    let available = 0
    prepareReplyIndexes(db, key, () => {
      if (quota === undefined) return true
      const { pages, size, free } = db.prepare(`SELECT page_count AS pages, page_size AS size, freelist_count AS free
        FROM pragma_page_count, pragma_page_size, pragma_freelist_count`).get()!
      const bytes = Number(pages) * Number(size)
      if (db.isTransaction) {
        // Repeating a rolled-back build on every page would scan the archive
        // again with no prospect of fitting. Retry when room actually returns.
        if (bytes > quota) this.replyIndexRoom = available + bytes - quota
        return bytes <= quota
      }
      available = quota - bytes + Number(free) * Number(size)
      return bytes <= quota && available >= Math.max(Number(size), this.replyIndexRoom)
    })
  }
  /** The caller has checked the original user grant or a concrete account policy inside this transaction. */
  insertGrant(db:DatabaseSync,input:Grant,mote:string,initialCursor?:string) {
    const source=sourceKey(input.source)
    db.prepare('INSERT OR IGNORE INTO channels(source,cursor) VALUES (?,?)').run(source,initialCursor ?? null)
    db.prepare('INSERT INTO subscriptions(id,target,mote,source,grant_json) VALUES (?,?,?,?,?)')
      .run(input.subscriptionId,targetKey(input.target),mote,source,JSON.stringify(input))
    if (input.receiving === false) db.prepare('INSERT INTO context_delivery VALUES (?,0,0)').run(input.subscriptionId)
  }

  grant({ expectedRetention, ...input }: Grant, mote: string, validateWrite?: () => void) {
    const source = sourceKey(input.source), target = targetKey(input.target)
    const created = this.transaction(db => {
      const prior = db.prepare('SELECT source,target,mote,grant_json FROM subscriptions WHERE id=?').get(input.subscriptionId)
      if (prior) {
        const { scope, receiving = true } = JSON.parse(String(prior.grant_json)) as Grant
        if (receiving !== (input.receiving ?? true) || prior.source !== source || prior.target !== target || prior.mote !== mote || scope?.read !== input.scope?.read ||
          scope?.range?.from !== input.scope?.range?.from || scope?.range?.to !== input.scope?.range?.to) conflict()
        return // Retrying a grant cannot resurrect a revoked subscription.
      }
      if (db.prepare('SELECT 1 FROM subscriptions WHERE target=? AND mote=? AND source=? AND active=1').get(target,mote,source)) conflict()
      validateWrite?.()
      // Only a new grant depends on the retention the person saw. A page advance
      // or a retry of a committed grant must not require a new confirmation.
      if (expectedRetention !== undefined && this.sources.find(input.source)?.retention !== expectedRetention)
        throw new AgentMuxError('Review the saved source. Its retention changed or the source is unavailable.', 'INVALID_CONTROL_REQUEST')
      this.insertGrant(db,input,mote)
      return true
    })
    if (created) {
      if (input.receiving !== false && (!input.scope || input.scope.read === 'full')) this.prepareReplies(source)
      this.changes.grant('subscription', input)
    }
    return this.get(input.subscriptionId).subscription
  }
  delivery({target,subscriptionId,receiving,expectedRevision}: UserContextParamsMap['context.delivery'], mote?: string,
    validateResume?: (sub: Pick<Grant, 'source' | 'scope'>) => void) {
    let changed = false, cancelled = false
    const result = this.transaction(db => {
      const {subscription: sub, row} = this.subscriptionRecord(subscriptionId)
      const original = String(row.mote)
      // A user can always turn off an exact grant, even if the Home is offline.
      if (!sub.active || !sameMotePreferencesTarget(sub.target,target) || receiving && original !== mote) denied()
      if (sub.deliveryRevision !== expectedRevision) {
        if (sub.deliveryRevision === expectedRevision+1 && sub.receiving === receiving) return this.get(subscriptionId).subscription
        throw new AgentMuxError('Subscription changed. Refresh and check the original conversation before editing.', 'INVALID_CONTROL_REQUEST')
      }
      if (sub.receiving === receiving) return this.get(subscriptionId).subscription
      if (receiving) validateResume?.(sub)
      db.prepare(`INSERT INTO context_delivery VALUES (?,?,?) ON CONFLICT(subscription) DO UPDATE SET
        receiving=excluded.receiving,revision=excluded.revision`).run(subscriptionId,Number(receiving),expectedRevision+1)
      const saved = this.get(subscriptionId).subscription
      cancelled = !!this.hooks.delivery(saved,original,receiving)
      changed = true
      return saved
    })
    if (changed && receiving && (!result.scope || result.scope.read === 'full')) this.prepareReplies(sourceKey(result.source))
    if (changed) this.changes.grant('subscription', result)
    if (cancelled) this.changes.grant('activity', result)
    return result
  }

  /** Local inventory over grants, including paused grants and unavailable Homes. No account calls. */
  private sharingPage<Subscription extends HookSubscription>({source,after = ''}: UserContextParamsMap['context.sharing'],
    supported:(adapter:string)=>boolean, read: (id: string) => Subscription, subscriptionId?: string) {
    if (!this.exists) return {items:[],next:null}
    const list = 'SELECT id FROM subscriptions WHERE active=1'+unexpired
    const now = Date.now()
    const ids = subscriptionId !== undefined
      ? this.db.prepare(list+' AND id=?').all(now,subscriptionId)
      : source
        ? this.db.prepare(list+' AND source=? AND id>? ORDER BY id LIMIT 51').all(now,sourceKey(source),after)
        : this.db.prepare(list+' AND id>? ORDER BY id LIMIT 51').all(now,after)
    const subscriptions = ids.slice(0,50).map(row => read(String(row.id)))
    const hooks = this.hooks.list(subscriptions,supported)
    const items = subscriptions.map((subscription,index) => ({subscription,hook:hooks[index]!}))
    return {items,next:ids.length>50 ? subscriptions.at(-1)!.subscriptionId : null}
  }

  hookDirectory(after: string, supported:(adapter:string)=>boolean, subscriptionId?: string) {
    return this.sharingPage({after}, supported, id => this.subscriptionRecord(id).subscription, subscriptionId)
  }

  sharing(input: UserContextParamsMap['context.sharing'], supported:(adapter:string)=>boolean): UserContextResultMap['context.sharing'] {
    const page = this.sharingPage(input, supported, id => this.get(id).subscription)
    const items = page.items.map(({subscription,hook}) => {
      const personal = this.sources.find(subscription.source)
      const latest = this.hooks.latest(subscription.subscriptionId)
      return {subscription,hook,...(personal && {personal}),...(latest && {latest})}
    })
    return {items,next:page.next}
  }

  withdraw(db: DatabaseSync, id: string) {
    const { changes } = db.prepare('UPDATE subscriptions SET active=0 WHERE id=? AND active=1').run(id)
    db.prepare(`UPDATE actions SET status='revoked' WHERE status IN ('approved','disclosed') AND
      (subscription=? OR id IN (SELECT operation FROM disclosures WHERE origin=?))`).run(id,id)
    return { removed: changes, cancelled: this.hooks.disable(id) }
  }
  revoke(id: string) {
    const { removed, cancelled } = this.transaction(db => {
      db.prepare('UPDATE hook_intake_sources SET backfill=NULL,retired=0 WHERE subscription=?').run(id)
      return this.withdraw(db,id)
    })
    // The commit is final even if assembling the detailed receipt fails.
    if (removed) this.changes.grant('subscription', id)
    if (cancelled) this.changes.grant('activity', id)
    return this.get(id).subscription
  }
  private subscriptionRecord(id: string) {
    const row = this.db.prepare(`SELECT s.grant_json,s.source,s.mote,
      s.active AND NOT EXISTS (SELECT 1 FROM hook_intake_sources i WHERE i.subscription=s.id AND i.expires<=?) AS active,
      s.reviewed,c.collected,c.more,c.issue,c.cursor,d.receiving,d.revision
      FROM subscriptions s JOIN channels c USING(source) LEFT JOIN context_delivery d ON d.subscription=s.id WHERE s.id=?`).get(Date.now(),id)
    if (!row) denied()
    const grant: Grant = JSON.parse(String(row.grant_json))
    const subscription = { ...grant, active: !!row.active,
      receiving: !!row.active && row.receiving !== 0, deliveryRevision: Number(row.revision ?? 0) }
    return { row, subscription }
  }
  subscriptionAccess(id: string) {
    const { row, subscription } = this.subscriptionRecord(id)
    return { subscription, mote:String(row.mote) }
  }
  get(id: string) {
    const { row, subscription: grant } = this.subscriptionRecord(id)
    const reviewed = Number(row.reviewed)
    const pending = visibleSequence(this.db,String(row.source),grant.scope,reviewed) > 0
    const archive = !!grant.scope?.range
    const subscription: ContextSubscription = { ...grant, reviewed, pending,
      collectedAt: archive ? null : row.collected as number | null, more: !archive && !!row.more, issue: archive ? null : row.issue as string | null }
    return { subscription, cursor: row.cursor as string | null, mote: String(row.mote) }
  }
  receiving(id:string, revision?:number) {
    const row = this.db.prepare(`SELECT d.revision FROM subscriptions s LEFT JOIN context_delivery d ON d.subscription=s.id
      WHERE s.id=? AND s.active=1 AND COALESCE(d.receiving,1)=1
       AND NOT EXISTS (SELECT 1 FROM hook_intake_sources i WHERE i.subscription=s.id AND i.expires<=?)`).get(id,Date.now())
    return !!row && (revision === undefined || Number(row.revision ?? 0) === revision)
  }

  hasSubscriptions(target: MotePreferencesTarget) {
    if (!this.exists) return false
    return !!this.db.prepare(`SELECT 1 FROM subscriptions s LEFT JOIN context_delivery d ON d.subscription=s.id
      WHERE s.target=? AND s.active=1 AND COALESCE(d.receiving,1)=1
      AND NOT EXISTS (SELECT 1 FROM hook_intake_sources i WHERE i.subscription=s.id) LIMIT 1`).get(targetKey(target))
  }
  /** The original grant and last committed position. No message body or native cursor leaves Context. */
  private position(target: MotePreferencesTarget, mote: string, id: string) {
    const { subscription, mote: original } = this.get(id)
    if (!subscription.active || mote !== original || !sameMotePreferencesTarget(subscription.target, target)) denied()
    return { subscription, through: visibleSequence(this.db,sourceKey(subscription.source),subscription.scope) }
  }
  list(target: MotePreferencesTarget, mote: string, after = '', exact?: string, receivingOnly = false) {
    // A paused grant can still have pending data through another consumer of the same source.
    const visible = unexpired + (receivingOnly
      ? ' AND NOT EXISTS (SELECT 1 FROM context_delivery d WHERE d.subscription=subscriptions.id AND d.receiving=0)' : '')
    if (exact) {
      const row = this.db.prepare('SELECT 1 FROM subscriptions WHERE id=? AND target=? AND mote=? AND active=1'+visible)
        .get(exact,targetKey(target),mote,Date.now())
      return {subscriptions:row ? [this.get(exact).subscription] : [], next:null}
    }
    const ids = this.db.prepare('SELECT id FROM subscriptions WHERE target=? AND mote=? AND active=1 AND id>?'+visible+' ORDER BY id LIMIT 51')
      .all(targetKey(target),mote,after,Date.now())
    const subscriptions = ids.slice(0,50).map(row => this.get(String(row.id)).subscription)
    return { subscriptions, next: ids.length > 50 ? subscriptions.at(-1)!.subscriptionId : null }
  }
  /** Save an uncommitted first window before I/O. Reopening cannot slide it past missed messages. */
  begin(source: ContextSource, cursor: string) {
    if (!this.db.prepare('UPDATE channels SET cursor=? WHERE source=? AND cursor IS NULL')
      .run(cursor,sourceKey(source)).changes) conflict()
  }
  fail(source: ContextSource, cursor: string | null, issue?: string) {
    const message = issue ?? 'Collection unconfirmed. Check the original account and channel permissions, then retry context sync.'
    if (this.db.prepare('UPDATE channels SET issue=? WHERE source=? AND cursor IS ? AND issue IS NOT ?')
      .run(message,sourceKey(source),cursor,message).changes) this.changes.publish({ kind: 'collection', source })
  }
  append(access: Collection, prior: string | null, page: { cursor: string; events: ContextSignal[]; more: boolean },
    resourceKeys?: UserContextChannel['resourceKeys']) {
    const key = sourceKey(access.source)
    const saved = this.transaction(db => {
      if ('generation' in access) {
        this.sources.access(access.source, access.generation)
        if (access.check?.recent ? !this.sources.progress.matches(key, prior)
          : this.sources.checkpoint(access.source).cursor !== prior) conflict()
      } else {
        if (!this.receiving(access.subscriptionId,access.deliveryRevision)) denied()
        if (!db.prepare('SELECT 1 FROM channels WHERE source=? AND cursor IS ?').get(key,prior)) conflict()
      }
      let written = 0
      const addedTopics: AddedTopic[] = []
      const admission = this.runContextPage(db,page.events,
        pageEvents => {
          written = appendSignals(db,key,access,pageEvents,resourceKeys,addedTopics)
          if ('generation' in access) {
            if (!access.check?.recent) this.sources.commit(access.source,prior,page)
            if (access.check) this.sources.progress.finish(key, access.check, {
              cursor: page.cursor, more: page.more, received: page.events.length, written
            })
          } else if (!db.prepare('UPDATE channels SET cursor=?,collected=?,more=?,issue=NULL WHERE source=? AND cursor IS ?')
            .run(page.cursor,Date.now(),Number(page.more),key,prior).changes) conflict()
        },
        retractions => { if (retractions.length) appendSignals(db,key,access,retractions) })
      if (!admission.advance) {
        if ('generation' in access) {
          const issue = admission.issue ?? contextQuotaIssue
          if (!access.check?.recent) this.sources.issue(access.source, prior, issue)
          if (access.check) this.sources.progress.finish(key, access.check, { issue })
        } else if (!db.prepare('UPDATE channels SET issue=? WHERE source=? AND cursor IS ?')
          .run(admission.issue ?? contextQuotaIssue,key,prior).changes) conflict()
      } else if ('generation' in access) {
        rememberAddedTopics(db,key,addedTopics,() => this.quotaBytes === undefined || this.storageBytes(db) <= this.quotaBytes)
        // Bind the counts to this commit, not to a subsequent check of the same source.
        return { ...this.sources.info(access.source), page: { received: page.events.length, written } }
      }
    })
    if (page.events.length) this.prepareReplies(key)
    // A scheduled page publishes once its active marker has also cleared.
    if (!('generation' in access) || !access.check) this.changes.publish({ kind: 'collection', source: access.source })
    return saved
  }
  query(input:UserContextParamsMap['context.query'], nativeAccount: NativeAccount) {
    return query(this.db,input,source=>this.sources.info(source),nativeAccount)
  }
  search(input: UserContextParamsMap['context.search'], project: Project) {
    if (!this.searchReady) {
      try {
        this.transaction(db => {
          const before = this.quotaBytes === undefined ? 0 : this.storageBytes(db)
          db.exec(searchSchema)
          if (this.quotaBytes !== undefined && this.storageBytes(db) > Math.max(before, this.quotaBytes))
            throw new AgentMuxError('Search needs more local storage. Review the Context quota and retry.', 'CONTEXT_STORAGE_QUOTA_EXCEEDED')
        }, 'read')
        this.searchReady = true
      } catch (error) {
        if (error instanceof AgentMuxError) throw error
        throw new AgentMuxError('Could not prepare saved message search. Check local storage and retry the search.', 'CONTROL_UNAVAILABLE')
      }
    }
    return this.transaction(db => searchHistory(db,input,project), 'read')
  }
  link(input: UserContextParamsMap['context.link']) {
    if (!this.exists) unavailableLink()
    return this.transaction(db => {
      const before = this.quotaBytes === undefined ? 0 : this.storageBytes(db)
      const link = linkPersonal(db, input)
      if (this.quotaBytes !== undefined && this.storageBytes(db) > Math.max(before, this.quotaBytes))
        throw new AgentMuxError('Review the Context storage quota before creating this link.', 'CONTEXT_STORAGE_QUOTA_EXCEEDED')
      return link
    })
  }
  resolveLink(input: UserContextParamsMap['context.resolve-link']) {
    this.signal.throwIfAborted()
    if (this.database) return this.transaction(db => resolvePersonalLink(db, input), 'read')
    // Following an external link must never initialize or migrate a closed archive.
    if (!statSync(this.path, { throwIfNoEntry: false })?.isFile()) unavailableLink()
    const reader = new DatabaseSync(this.path, { readOnly: true })
    try {
      reader.exec('BEGIN')
      const identity = contextIdentity(reader)
      if (identity.kind !== 'ready' || readIdentity(identityPath(this.path)) !== identity.incarnation) unavailableLink()
      return resolvePersonalLink(reader, input)
    } finally { reader.close() }
  }
  // Resolve, authorize and read one current original in the same snapshot. The
  // durable address follows edits, but an Agent's temporary grant never does.
  linkedSignal(url: string, sequence: number, pin?: { sourceKey: string; id: string; generation: number }) {
    if (this.signal.aborted || !this.exists) unavailableLink()
    return this.transaction(db => {
      const { source, message } = resolvePersonalLink(db,{url})
      const key = sourceKey(source)
      if (!message || message.sequence !== sequence || pin && (key !== pin.sourceKey || pin.id !== message.id)) unavailableLink()
      const { generation, retention } = this.sources.access(source,pin?.generation)
      if (retention !== 'full') unavailableLink()
      const event = this.currentSignal(source,sequence)
      if (event.id !== message.id || event.deleted || event.retained || event.kind === 'document') unavailableLink()
      return { sourceKey:key, generation, event }
    },'read')
  }
  around(input:UserContextParamsMap['context.around']) {
    this.sources.info(input.ref.source)
    return around(this.db,input)
  }
  private readHit<T>(source: ContextSource, sequence: number | undefined, expected: string | undefined, read: () => T) {
    if (expected === undefined) return read()
    if (sequence === undefined) throw new AgentMuxError('Choose a saved search result.', 'INVALID_CONTROL_REQUEST')
    return this.transaction(db => {
      checkSearchHit(db,source,sequence,expected)
      return read()
    }, 'read')
  }
  history(request: UserContextParamsMap['context.history']) {
    if (request.checkpoint && request.expectedVersion === undefined)
      return this.transaction(() => this.historyWindow(request),'read')
    return this.readHit(request.source,request.anchor,request.expectedVersion,() => this.historyWindow(request))
  }
  private historyWindow(request: UserContextParamsMap['context.history']) {
    const { source, range, after, limit = 10, recent } = request
    this.sources.info(source)
    const key = sourceKey(source)
    const page = historyPage(this.db, key, recent ? after : after ?? 0, limit, range ? { read:'full', range } : undefined, request)
    if (recent) describeRecordedHooks(this.db, key, page.events)
    const reactions = request.reactions && recent && request.bodies && request.rich === 'structured'
      ? this.extras.readReactions(key, page.events) : undefined
    return { source, ...page, ...(reactions?.length && { reactions }), ...historyChanges(this.db,key,request) }
  }
  async versions(request: UserContextParamsMap['context.versions'], project: Project, caller: UserContextCaller) {
    const { source, sequence } = request
    const read = messageVersions(request,project)
    let generation: number | undefined
    for (;;) {
      caller.signal?.throwIfAborted()
      const { page, index } = this.transaction(db => {
        const access = this.sources.access(source,generation)
        generation = access.generation
        const current = this.currentSignal(source,sequence)
        if (access.retention !== 'full' || current.deleted || current.retained || current.kind === 'document')
          throw new AgentMuxError('Choose a saved message with a readable body on a full source.', 'CONTROL_PERMISSION_DENIED')
        const index = indexVersions(db)
        return { index, page:index.ready ? read(db,current,index.through) : undefined }
      }, 'read')
      index.commit()
      if (page) return page
      await yieldToHost()
      await caller.assertCurrent()
    }
  }
  item({ source, sequence, expectedVersion, presentation }: UserContextParamsMap['context.item']) {
    return this.readHit(source,sequence,expectedVersion,() => {
      this.sources.info(source)
      return { source, sequence, event: this.currentSignal(source, sequence, presentation === 'identified') }
    })
  }
  // Policy and the exact message version must exist in the same snapshot.
  // Attachment pulls need neither the history window nor the source's date span.
  resourceEvent({ source, sequence, resourceId }: UserContextParamsMap['context.resource'], generation: number) {
    const read = () => {
      if (this.sources.access(source, generation).retention !== 'full') denied()
      const event = this.currentSignal(source, sequence)
      if (event.deleted || event.retained || !event.resources?.includes(resourceId)) denied()
      return event
    }
    return this.db.isTransaction ? read() : this.transaction(read, 'read')
  }
  private currentSignal(source: ContextSource, sequence: number, identified = false) {
    const { table } = visibility(undefined,true)
    const row = this.db.prepare(`SELECT data FROM ${table} WHERE source=? AND seq=?`).get(sourceKey(source),sequence)
    if (!row) throw new AgentMuxError('Read the current item from context history on this source.', 'INVALID_CONTROL_REQUEST')
    return personalSignal(personalDisplay(this.db, sequence, JSON.parse(String(row.data)), identified))
  }
  nextScheduledTopic(source: ContextSource, generation: number, hints: Set<string>) {
    return this.transaction(db => {
      const access = this.sources.access(source, generation)
      const saved = this.sources.info(source)
      if (access.retention !== 'full' || !saved.continuous) denied()
      const next = nextTopic(db, sourceKey(source), hints)
      if (!this.withinQuota(db))
        throw new AgentMuxError(contextQuotaIssue, 'CONTROL_UNAVAILABLE')
      return { saved, ...next }
    })
  }
  beginTopic(request: TopicRequest) {
    return this.transaction(db => {
      const { position } = this.topicPosition(request)
      if (request.scheduled) {
        position.generation = claimScheduledTopic(db,sourceKey(request.source),position.threadId,request.anchor)
        return position
      }
      // Claim an empty first page before reading. A newer first read can
      // replace this claim even after a crash. Its completion must never
      // make an older read look current again by deleting the last cursor.
      if (position.cursor === null) {
        position.generation = randomUUID()
        db.prepare(`INSERT INTO personal_topic_pages(source,topic,generation) VALUES (?,?,?)
          ON CONFLICT(source,topic) DO UPDATE SET generation=excluded.generation`)
          .run(sourceKey(request.source), position.threadId, position.generation)
      }
      return position
    })
  }
  abandonTopic(request: TopicRequest, position: TopicPosition, error?: unknown) {
    if (this.signal.aborted) return
    if (request.scheduled) {
      const retry = error instanceof Error && 'retryAt' in error ? error.retryAt : undefined
      if (typeof retry === 'number' && Number.isSafeInteger(retry) && retry > Date.now() && retry <= 8640000000000000)
        this.transaction(db => {
          this.topicPosition(request, position)
          delayScheduledTopics(db,sourceKey(request.source),retry)
        })
      return
    }
    if (position.cursor !== null) return
    this.db.prepare('DELETE FROM personal_topic_pages WHERE source=? AND topic=? AND generation=? AND cursor IS NULL')
      .run(sourceKey(request.source), position.threadId, position.generation)
  }
  // A local sequence identifies an exact current message, never a platform cursor.
  // Another message in the same topic may resume its page after a restart.
  topicPosition({ source, anchor, expectedRevision, scheduled }: TopicRequest, prior?: TopicPosition) {
    // A normal check can advance during a slow automatic topic read. Its
    // cursor is independent, but a policy change must invalidate that read.
    const access = scheduled && prior ? this.sources.access(source, prior.sourceGeneration)
      : this.sources.access(source, undefined, expectedRevision)
    if (scheduled && !this.sources.info(source).continuous) denied()
    if (access.retention !== 'full')
      throw new AgentMuxError('Enable full messages for this source before importing replies.', 'CONTROL_PERMISSION_DENIED')
    const { id, threadId, deleted } = this.currentSignal(source, anchor)
    if (deleted || !threadId)
      throw new AgentMuxError('Choose a current message with a confirmed topic.', 'INVALID_CONTROL_REQUEST')
    const table = scheduled ? 'personal_topic_checks' : 'personal_topic_pages'
    const row = this.db.prepare(`SELECT generation,cursor FROM ${table} WHERE source=? AND topic=?`)
      .get(sourceKey(source), threadId) as { generation: string; cursor: string | null } | undefined
    const position = { id, threadId, cursor: row?.cursor ?? null, generation: row?.generation ?? null, sourceGeneration: access.generation }
    if (prior && (prior.id !== id || prior.threadId !== threadId || prior.generation !== position.generation)) sourceConflict()
    return { access, position }
  }
  appendTopic(request: TopicRequest, prior: TopicPosition, page: { cursor: string; more: boolean; events: ContextSignal[] },
    resourceKeys?: UserContextChannel['resourceKeys']) {
    let withdrawn = 0
    const result = this.transaction(db => {
      // BEGIN IMMEDIATE serialises this compare-and-swap, including explicit
      // restarts that may receive the same opaque token from the connector.
      const { access } = this.topicPosition(request, prior)
      const key = sourceKey(request.source)
      let written = 0
      const addedTopics: AddedTopic[] = []
      const admission = this.runContextPage(db, page.events, events => {
        const before = request.scheduled ? lastSequence(db,key) : 0
        written = appendSignals(db, key, access, events, resourceKeys, addedTopics)
        if (request.scheduled) commitScheduledTopic(db,key,prior.threadId,page.more ? page.cursor : null,before,events)
        else if (page.more) db.prepare('UPDATE personal_topic_pages SET generation=?,cursor=? WHERE source=? AND topic=?')
          .run(randomUUID(), page.cursor, key, prior.threadId)
        else db.prepare('DELETE FROM personal_topic_pages WHERE source=? AND topic=?').run(key, prior.threadId)
      }, deleted => { withdrawn = appendSignals(db, key, access, deleted) })
      if (!admission.advance) return
      if (!request.scheduled)
        rememberAddedTopics(db,key,addedTopics,() => this.quotaBytes === undefined || this.storageBytes(db) <= this.quotaBytes)
      return { ...this.sources.info(request.source),
        topicPage: { anchor: request.anchor, received: page.events.length, written, more: page.more } }
    })
    if (result?.topicPage.written) this.prepareReplies(sourceKey(request.source))
    if (result?.topicPage.written || withdrawn) this.changes.publish({ kind: 'collection', source: request.source })
    // Preserve eligible retractions from the same page even when quota denied the rest.
    if (!result) throw new AgentMuxError(contextQuotaIssue, 'CONTROL_UNAVAILABLE')
    return result
  }
  events(subscription: ContextSubscription, after = subscription.reviewed, limit = 10) {
    return { subscription, ...historyPage(this.db,sourceKey(subscription.source),after,limit,subscription.scope) }
  }
  subscribedContext(original: Grant & { deliveryRevision: number }, input: UserContextParamsMap['context.resolve' | 'context.events'],
    project: Project, beforeReply?: (check: () => void) => void,
    scan?: { stream: string; role: string }) {
    const witness = beforeReply && resolutionWitness(original)
    if (witness) beforeReply?.(() => this.transaction(db => {
      if (!this.receiving(original.subscriptionId,original.deliveryRevision)) denied()
      witness.check(db)
    }, 'read'))
    return this.transaction(db => {
      if ('sequence' in input) {
        if (!this.receiving(original.subscriptionId,original.deliveryRevision)) denied()
        return resolveContext(db,original,input.sequence,project,witness)
      }
      const { subscription } = this.get(original.subscriptionId)
      if (!subscription.receiving || subscription.deliveryRevision !== original.deliveryRevision) denied()
      const progress = scan && scanPosition(db,{ subscriptionId: original.subscriptionId, stream: scan.stream }).through
      const after = input.after ?? progress
      const page = this.events(subscription,after,input.limit)
      const contexts = page.events.map(event => resolveContext(db,subscription,event.sequence,project,witness))
      const result = { ...page, contexts, events:page.events.map((event,index) => contextPreview(contexts[index]!,event)) }
      if (!scan) return result
      const receipt = scanReceipt({ subscriptionId: original.subscriptionId, stream: scan.stream,
        deliveryRevision: original.deliveryRevision, after: after! },page.events,scan.role)
      return { ...result, progress, receipt }
    }, 'read')
  }
  commitScan(request: UserContextParamsMap['context.commit-scan'], role: string) {
    return this.transaction(db => {
      const { subscription } = this.get(request.subscriptionId)
      if (!subscription.receiving || subscription.deliveryRevision !== request.deliveryRevision) denied()
      const result = advanceScan(db,request,role,() =>
        scanReceipt(request,this.events(subscription,request.after,request.count).events,role))
      if (this.quotaBytes !== undefined && this.storageBytes(db) > this.quotaBytes)
        throw new AgentMuxError(contextQuotaIssue, 'CONTROL_UNAVAILABLE')
      return result
    })
  }
  private entry(subscription: ContextSubscription, sequence: number) {
    const { table,condition,args } = visibility(subscription.scope)
    const row = this.db.prepare(`SELECT data FROM ${table} WHERE source=? AND seq=?${condition}`)
      .get(sourceKey(subscription.source),sequence,...args)
    if (!row) throw new AgentMuxError('This message could not be verified in the current reading range.', 'CONTROL_PERMISSION_DENIED')
    return JSON.parse(String(row.data)) as ContextSignal
  }
  read(subscription: ContextSubscription, sequence: number) {
    if (subscription.scope && subscription.scope.read !== 'full') denied()
    return { subscriptionId: subscription.subscriptionId, source: subscription.source, sequence, event:publicSignal(this.entry(subscription,sequence)) }
  }
  review(sub: ContextSubscription, sequence: number) {
    this.entry(sub,sequence)
    if (this.db.prepare('UPDATE subscriptions SET reviewed=? WHERE id=? AND active=1 AND reviewed<?').run(sequence,sub.subscriptionId,sequence).changes)
      this.changes.grant('review', sub)
    return this.get(sub.subscriptionId).subscription
  }
  /** A disclosure identifies an exact current revision and a different audience of this same Mote. */
  private checkOrigin(destination: ContextSubscription, origin: NonNullable<Approval['origin']>) {
    const original = this.get(origin.subscriptionId)
    if (!original.subscription.receiving || !sameMotePreferencesTarget(original.subscription.target,destination.target) ||
      original.mote !== this.get(destination.subscriptionId).mote ||
      sourceKey(destination.source) === sourceKey(original.subscription.source)) denied()
    const { event } = this.read(original.subscription,origin.sequence)
    if (event.deleted || event.retained) denied()
  }
  approve(sub: ContextSubscription, request: Approval, disclosure: boolean) {
    const { operationId, origin, text } = request
    if (sourceKey(request.source) !== sourceKey(sub.source)) conflict()
    return this.transaction(db => {
      if (!this.get(sub.subscriptionId).subscription.active) denied()
      if (origin) this.checkOrigin(sub,origin)
      if (!origin || disclosure) {
        const created = db.prepare('INSERT OR IGNORE INTO actions(id,subscription,body,status) VALUES (?,?,?,?)')
          .run(operationId,sub.subscriptionId,text,origin ? 'disclosed' : 'approved')
        if (created.changes && origin) db.prepare('INSERT INTO disclosures(operation,origin,seq) VALUES (?,?,?)')
          .run(operationId,origin.subscriptionId,origin.sequence)
      }
      const receipt = this.action(sub,operationId)
      if (receipt.text !== text || origin?.subscriptionId !== receipt.origin?.subscriptionId || origin?.sequence !== receipt.origin?.sequence)
        conflict()
      if (!disclosure && receipt.status === 'disclosed') {
        db.prepare("UPDATE actions SET status='approved' WHERE id=?").run(operationId)
        return this.action(sub,operationId)
      }
      return receipt
    })
  }
  action(sub: ContextSubscription, operationId: string): ContextActionReceipt {
    const row = this.db.prepare(`SELECT a.body,a.status,a.message,d.origin,d.seq FROM actions a
      LEFT JOIN disclosures d ON d.operation=a.id WHERE a.id=? AND a.subscription=?`).get(operationId,sub.subscriptionId)
    if (!row) denied()
    return { subscriptionId: sub.subscriptionId, operationId, source: sub.source, text: String(row.body),
      ...(row.origin ? { origin:{subscriptionId:String(row.origin),sequence:Number(row.seq)} } : {}),
      status: row.status as ContextActionReceipt['status'], messageId: row.message as string | null }
  }
  /** A destination grant alone cannot reveal a draft after its origin changes or is revoked. */
  receipt(sub: ContextSubscription, operationId: string, agent: boolean) {
    const action = this.action(sub,operationId)
    if (agent && action.origin && action.status !== 'sent' && action.status !== 'unknown') {
      if (action.status === 'revoked') denied()
      this.checkOrigin(sub,action.origin)
    }
    return action
  }
  claim(sub: ContextSubscription, operationId: string) {
    return this.transaction(db => {
      const receipt = this.action(sub,operationId)
      if (receipt.status !== 'approved') return false
      if (receipt.origin) this.checkOrigin(sub,receipt.origin)
      return db.prepare(`UPDATE actions SET status='unknown' WHERE id=? AND subscription=? AND status='approved'
        AND EXISTS(SELECT 1 FROM subscriptions WHERE id=? AND active=1)`).run(operationId,sub.subscriptionId,sub.subscriptionId).changes === 1
    })
  }
  sent(sub: ContextSubscription, operationId: string, messageId: string) {
    this.db.prepare("UPDATE actions SET status='sent',message=? WHERE id=? AND subscription=? AND status='unknown'")
      .run(messageId,operationId,sub.subscriptionId)
  }
}

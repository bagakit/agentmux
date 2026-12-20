import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { CONTEXT_REACTION_PAGE_BYTES, CONTEXT_PRESENTATION_PAGE_BYTES, hasContextAuthor, isDocumentOnlyChannel,
  observeRead, parseContextMessageDetail, parseContextMessageReactions, type ContextMessageDetail, type ContextSource,
  type ContextMessageReactions, type ContextSignal, type HumanSource, type UserContextChannel } from '@agentmux/core'
import { supportsReactions } from '../connectors/human.js'
import { withPersonalHints, revision, sentRows, visibility } from './signals.js'
import { sourceKey, type PersonalSources } from './sources.js'

// Current sequences are unique across both archives. Retiring either version
// also retires any in-flight observation, including before a process restart.
type Section = 'reactions' | 'message_details'
const schema = (section: Section) => `
  CREATE TABLE IF NOT EXISTS personal_${section}(
    seq INTEGER PRIMARY KEY, source TEXT NOT NULL REFERENCES personal_sources(source), data TEXT, claim TEXT);
  ${['signals', 'personal_signals'].map(table => `
    CREATE TRIGGER IF NOT EXISTS retire_${table}_${section} AFTER DELETE ON ${table}
      BEGIN DELETE FROM personal_${section} WHERE seq=old.seq; END;
    CREATE TRIGGER IF NOT EXISTS retire_${table}_${section === 'reactions' ? 'reaction' : section}_version AFTER UPDATE OF data ON ${table}
      WHEN json_extract(new.data,'$.id','$.senderId','$.kind','$.deleted','$.retained','$.updatedAt','$.updatedAtUs') IS NOT
        json_extract(old.data,'$.id','$.senderId','$.kind','$.deleted','$.retained','$.updatedAt','$.updatedAtUs')
      BEGIN DELETE FROM personal_${section} WHERE seq=old.seq; END;`).join('')}`

type PageEvent = ContextSignal & { sequence: number }
const fields = (size: number) => Array(size).fill('?').join(',')
const batchSize = 50

function sameOriginal(saved: ContextSignal, observed: ContextSignal) {
  return hasContextAuthor(observed) && observed.senderId === saved.senderId && observed.kind === saved.kind &&
    observed.at === saved.at && observed.text === saved.text && revision(observed) === revision(saved) &&
    !!observed.edited === !!saved.edited
}

type Row = ContextMessageReactions | ContextMessageDetail
type Projection<T extends Row> = {
  section: Section
  bytes: number
  parse(value: unknown): T
  accepts(channel: UserContextChannel): boolean
  immutable?: boolean
  select?(event: ContextSignal, channel: UserContextChannel): boolean
  query(channel: UserContextChannel, source: ContextSource, events: ContextSignal[], current: () => Promise<void>, signal: AbortSignal): Promise<T[]>
}

function authors(events: ContextSignal[]) {
  const names = new Map<string,string>()
  for (const { senderName, senderId } of events) {
    const name = senderName?.trim()
    if (!name || name.length > 128) continue
    names.set(senderId, names.has(senderId) && names.get(senderId) !== name ? '' : name)
  }
  for (const [id, name] of names) if (!name) names.delete(id)
  return names
}

const reactions: Projection<ContextMessageReactions> = {
  section: 'reactions', bytes: CONTEXT_REACTION_PAGE_BYTES, parse: parseContextMessageReactions,
  accepts: supportsReactions,
  query: (channel, source, events, current, signal) => channel.messageReactions!(source, events.map(event => event.id),
    current, signal, authors(events))
}
const details: Projection<ContextMessageDetail> = {
  section: 'message_details', immutable: true, bytes: CONTEXT_PRESENTATION_PAGE_BYTES, parse: parseContextMessageDetail,
  accepts: channel => typeof channel.messageDetails === 'function' && typeof channel.needsMessageDetails === 'function' &&
    !isDocumentOnlyChannel(channel.capabilities),
  select: (event, channel) => channel.needsMessageDetails!(event),
  query: (channel, source, events, current, signal) => channel.messageDetails!(source, events, current, signal)
}

function empty(row: Row) { return 'reactions' in row && !row.reactions.length }

function confirmed<T extends Row>(projection: Projection<T>, rows: T[], targets: Map<string, number>, inline: boolean) {
  if (!Array.isArray(rows) || rows.length > (inline ? batchSize : targets.size)) return
  const result = new Map<number, string | null>()
  const seen = new Set<string>()
  for (const raw of rows) {
    // An inline page may also describe a tombstone, system notice or edit
    // that did not become the current stored version.
    if (inline && !targets.has(raw?.messageId)) continue
    let row: T
    try { row = projection.parse(raw) }
    catch {
      // A missing preview is retryable. Reaction batches retain their
      // all-or-nothing semantics, including explicit removals.
      if (projection.immutable) continue
      throw new Error('Invalid reaction batch.')
    }
    const sequence = targets.get(row.messageId)
    if (sequence === undefined || seen.has(row.messageId)) return
    seen.add(row.messageId)
    const data = JSON.stringify(row)
    // No page can deliver a group larger than the entire reply allowance.
    if (Buffer.byteLength(data) <= projection.bytes - 2)
      result.set(sequence, empty(row) ? null : data)
  }
  return result
}

/** Personal display evidence only. Never merge these names into a ContextSignal. */
export class PersonalMessageExtras {
  private readonly batches = new Set<Promise<void>>()

  constructor(private readonly db: DatabaseSync, private readonly sources: PersonalSources,
    private readonly stopped: AbortSignal, private readonly quota?: number) {}

  // Match the archive's other optional caches. An explicit quota reserves
  // capacity for original messages, tombstones and control transactions.
  get available() { return this.quota === undefined && !this.stopped.aborted }

  readReactions(key: string, events: readonly PageEvent[]) {
    return this.read(reactions, key, events)
  }

  readDetails(source: ContextSource, events: readonly PageEvent[]) {
    return new Map(this.read(details, sourceKey(source), events)?.map(row => [row.messageId, row.presentation]))
  }

  private read<T extends Row>(projection: Projection<T>, key: string, events: readonly PageEvent[], limitPage = true) {
    const { section } = projection
    // Truncation is a transport budget decision. The original full message
    // remains identified by its source, sequence and native message ID.
    const eligible = events.filter(hasContextAuthor)
    if (!eligible.length) return
    try {
      if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(`personal_${section}`)) return
      const stored = this.db.prepare(`SELECT seq,data FROM personal_${section} WHERE source=?
        AND seq IN (${fields(eligible.length)}) AND data IS NOT NULL`).all(key, ...eligible.map(event => event.sequence))
      const rows = new Map(stored.map(row => [Number(row.seq), String(row.data)]))
      const result: T[] = []
      let remaining = limitPage ? projection.bytes - 2 : Infinity
      for (const event of eligible) {
        const data = rows.get(event.sequence)
        if (!data || Buffer.byteLength(data) > Math.min(projection.bytes, remaining)) continue
        try {
          const row = projection.parse(JSON.parse(data))
          const bytes = Buffer.byteLength(JSON.stringify(row))
          if (row.messageId !== event.id || empty(row) || bytes > remaining) continue
          remaining -= bytes + 1
          result.push(row)
        } catch { /* A damaged hint cannot hide another message. */ }
      }
      return result
    } catch { /* The existing archive remains readable without the optional table. */ }
  }

  // The same-source index lookup happens after the original page committed.
  // An empty manual page may refresh one recent window of the same conversation or topic.
  private claim(projection: Projection<Row>, saved: HumanSource, events: ContextSignal[], channel: UserContextChannel, topicId?: string) {
    const { section } = projection, { source } = saved, key = sourceKey(source)
    const page = new Map(events.map(event => [event.id, event]))
    return this.sources.writeCache(source, saved, (db, generation) => {
      const stored = events.length
        ? db.prepare(`SELECT seq,data FROM ${visibility(undefined, true).table}
            WHERE source=? AND native IN (${fields(page.size)})`).all(key, ...page.keys())
        : sentRows(db, key, { source, ...(topicId && { topicId }) }, batchSize)
      if (!stored.length) return
      const hints = !events.length ? new Map(db.prepare(
        `SELECT seq,hints FROM personal_signal_hints WHERE seq IN (${fields(stored.length)})`
      ).all(...stored.map(row => row.seq!)).map(row => [Number(row.seq), String(row.hints)])) : undefined
      const targets = new Map<string, number>()
      const originals: ContextSignal[] = []
      for (const row of stored) {
        const event = JSON.parse(String(row.data)) as ContextSignal
        if (!hasContextAuthor(event) || (topicId && (event.threadId ?? event.parentId ?? event.id) !== topicId)) continue
        const observed = page.get(event.id)
        if (events.length && (!observed || !sameOriginal(event, observed))) continue
        const original = observed ?? withPersonalHints(event, hints?.get(Number(row.seq)))
        if (projection.select && !projection.select(original, channel)) continue
        originals.push(original)
        targets.set(event.id, Number(row.seq))
      }
      if (!targets.size) return
      const token = randomUUID()
      db.exec(schema(section))
      if (projection.immutable) {
        // An archived original has at most one successful detail lookup.
        // A changed version retires that lookup with its sequence.
        const known = this.read(details, key, originals.map(event => ({ ...event, sequence: targets.get(event.id)! })), false)
        for (const row of known ?? []) targets.delete(row.messageId)
        if (!targets.size) return
      }
      db.prepare(`INSERT INTO personal_${section}(seq,source,claim) VALUES ${Array(targets.size).fill('(?,?,?)').join(',')}
        ON CONFLICT(seq) DO UPDATE SET claim=excluded.claim`)
        .run(...[...targets.values()].flatMap(sequence => [sequence, key, token]))
      return { targets, token, generation, originals: originals.filter(event => targets.has(event.id)) }
    })
  }

  async refresh(saved: HumanSource, events: ContextSignal[], channel: UserContextChannel,
    inline: { reactions?: ContextMessageReactions[] } | undefined,
    caller?: AbortSignal, topicId?: string) {
    if (!saved.enabled || saved.retention !== 'full' || !this.available || caller?.aborted || events.length > batchSize) return
    if (details.accepts(channel)) void this.supplement(details, saved, events, channel, topicId)
    if (reactions.accepts(channel) && (!inline || events.length && inline.reactions?.length)) {
      await this.supplement(reactions, saved, events, channel, topicId, inline?.reactions)
    }
  }

  private async supplement<T extends Row>(projection: Projection<T>, saved: HumanSource, events: ContextSignal[],
    channel: UserContextChannel, topicId?: string, inline?: T[]) {
    const { section } = projection
    let claim: ReturnType<PersonalMessageExtras['claim']>
    try {
      let rows = inline
      if (events.length && projection.select && !events.some(event => projection.select!(event, channel))) return
      claim = this.claim(projection, saved, events, channel, topicId)
      if (!claim) return
      const { targets, generation, token, originals } = claim
      if (!inline) {
        // The personal page was just committed. Its short-lived RPC can now
        // close. Keep only the original source policy and exact stored versions.
        const observation = new AbortController()
        const signal = AbortSignal.any([this.stopped, observation.signal, AbortSignal.timeout(20_000)])
        const current = () => {
          signal.throwIfAborted()
          this.sources.access(saved.source, generation)
          const active = this.db.prepare(`SELECT count(*) AS total FROM personal_${section}
            WHERE claim=? AND seq IN (${fields(targets.size)})`).get(token, ...targets.values())
          if (Number(active?.total) !== targets.size || !projection.accepts(channel)) throw new Error('Original message batch changed.')
        }
        // Bound concurrent native processes without losing a third source.
        // Waiting for a slot spends only this observation's own lifetime.
        while (this.batches.size >= 2) await observeRead(Promise.race(this.batches), signal)
        current()
        let release!: () => void
        const slot = new Promise<void>(resolve => { release = resolve })
        this.batches.add(slot)
        try {
          rows = await observeRead(projection.query(channel, { ...saved.source }, originals, async () => current(), signal), signal)
          signal.throwIfAborted()
        } finally {
          observation.abort()
          this.batches.delete(slot)
          release()
        }
      }
      if (!rows?.length) return
      const values = confirmed(projection, rows, targets, !!inline)
      if (!values?.size) return
      if (!projection.accepts(channel)) return
      const changed = this.sources.writeCache(saved.source, { generation }, db => {
        const update = db.prepare(`UPDATE personal_${section} SET data=?,claim=NULL WHERE seq=? AND claim=? AND data IS NOT ?`)
        const clear = db.prepare(`DELETE FROM personal_${section} WHERE seq=? AND claim=? AND data IS NOT NULL`)
        let changes = 0
        for (const [sequence, data] of values)
          changes += Number((data === null ? clear.run(sequence, token) : update.run(data, sequence, token, data)).changes)
        return changes
      })
      if (changed) this.sources.profilesChanged(saved.source)
    } catch { /* The committed page and previous observations remain available. */ }
    finally {
      if (claim && !this.stopped.aborted) {
        try {
          this.db.prepare(`DELETE FROM personal_${section} WHERE claim=? AND data IS NULL AND seq IN (${fields(claim.targets.size)})`)
            .run(claim.token, ...claim.targets.values())
        } catch { /* Unconfirmed claims cannot be read as data. */ }
      }
    }
  }
}

import { hash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { readContextContent } from '@agentmux/client-ui/agent-markdown'
import type { ContextMessagePart, ContextRange, ContextResolution, ContextSignal, ContextSubscription } from '@agentmux/core'
import { parentId, preview, previewText, publicSignal, replyTables, savedTime, signalReader, textPrefix,
  topic, visibility, type SignalRead } from '../human/signals.js'
import { sourceKey } from '../human/sources.js'
import { denied } from '../store.js'

type Item = ContextResolution['items'][number]
type Project = (adapterId: string, event: ContextSignal) => ContextMessagePart[] | undefined
const maxItems = 5
const replyProbeLimit = 20

export function contextPreview(resolution: ContextResolution, original: ContextSignal & { sequence: number; truncated: boolean }) {
  const { id, kind, at, senderId, sequence, deleted, retained } = original
  const anchor = resolution.items[0]!
  const body = anchor.state === 'available' ? previewText(anchor.text ?? '', anchor.truncated) : { text: '', truncated: false }
  return { id, kind, at, senderId, sequence, ...body, ...(deleted && { deleted }), ...(retained && { retained }) }
}

function projector(adapterId: string, read: ContextResolution['read'], project: Project) {
  let remaining = 4096
  let attachments = 8
  return ({ event, withheld }: SignalRead, sequence: number, relation: Item['relation']): Item => {
    const { at, senderId, kind } = event
    const item = { relation, sequence, at, senderId, kind }
    if (event.deleted) return { ...item, state: 'withdrawn' }
    if (read === 'metadata' || event.retained || kind === 'document') return { ...item, state: 'metadata' }
    if (withheld) return { ...item, state: 'withheld' }
    if (read === 'summary') {
      const { text, truncated } = preview(event, read)
      return { ...item, state: 'available', text, ...(truncated && { truncated: true }) }
    }
    const signal = publicSignal(event)
    let content: ReturnType<typeof readContextContent>
    try { content = readContextContent(signal, project(adapterId, signal)) }
    catch { return { ...item, state: 'unavailable' } }
    if (!content) return { ...item, state: 'unavailable' }
    const text = textPrefix(content.text, remaining)
    let truncated = text.length < content.text.length || content.media.length > attachments
    const media = content.media.slice(0, attachments).map(({ kind, name }) => {
      if (name && name.length > 256) truncated = true
      return { kind, ...(name && { name: textPrefix(name, 256) }) }
    })
    remaining -= text.length
    attachments -= media.length
    return { ...item, state: 'available', text, ...(truncated && { truncated: true }), ...(media.length && { media }) }
  }
}

type Link = { field: typeof parentId | typeof topic; id: string; probe?: ContextResolution }

function nearby(db: DatabaseSync, key: string, table: string, range: ContextRange | undefined, anchor: Item, link?: Link) {
  const match = link?.probe ? `,${link.field}=? AS matches` : ''
  const select = `SELECT seq,${savedTime} AS at${match} FROM ${table} WHERE source=?` +
    (link && !link.probe ? ` AND ${link.field}=?` : '')
  const args = !link ? [key] : link.probe ? [link.id, key] : [key, link.id]
  const limit = link?.probe ? replyProbeLimit + 1 : maxItems - 1
  function side(order: 'ASC' | 'DESC') {
    const newer = order === 'ASC'
    const op = newer ? '>' : '<'
    const rows = db.prepare(`${select} AND ${savedTime}=? AND seq${op}? ORDER BY seq ${order} LIMIT ?`)
      .all(...args, anchor.at, anchor.sequence, limit)
    const left = limit - rows.length
    if (left) {
      const edge = range ? ` AND ${savedTime}${newer ? '<' : '>='}?` : ''
      const bound = range ? [newer ? range.to : range.from] : []
      rows.push(...db.prepare(`${select} AND ${savedTime}${op}?${edge} ORDER BY at ${order},seq ${order} LIMIT ?`)
        .all(...args, anchor.at, ...bound, left))
    }
    if (!link?.probe) return rows
    if (rows.length > replyProbeLimit) {
      link.probe.incomplete = true
      rows.pop()
    }
    return rows.filter(row => row.matches === 1)
  }
  return { older: side('DESC'), newer: side('ASC') }
}

type Grant = Pick<ContextSubscription, 'subscriptionId' | 'source' | 'scope'>

// The receipt outlives the read transaction while Main is requalified. Keep
// only a digest per distinct original, never a second copy of its raw body.
export function resolutionWitness(subscription: Grant) {
  const versions = new Map<number, string>()
  const { source, scope } = subscription
  const key = sourceKey(source)
  const stamp = (data: string, withheld: boolean) => hash('sha256', (withheld ? '1' : '0') + data)
  return {
    record(sequence: number, data: string, withheld: boolean) {
      if (!versions.has(sequence)) versions.set(sequence, stamp(data,withheld))
    },
    check(db: DatabaseSync) {
      const { table, condition, args } = visibility(scope)
      const current = db.prepare(`SELECT seq,data FROM ${table} WHERE source=? AND seq=?${condition}`)
      const decode = signalReader(db,key,scope?.read ?? 'full')
      for (const [sequence, version] of versions) {
        const row = current.get(key,sequence,...args)
        if (!row || stamp(String(row.data),scope?.read === 'summary' && decode(row).withheld) !== version) denied()
      }
    }
  }
}

export function resolveContext(db: DatabaseSync, subscription: Grant, sequence: number,
  project: Project, witness?: ReturnType<typeof resolutionWitness>): ContextResolution {
  const { source, subscriptionId, scope } = subscription
  const key = sourceKey(source)
  const read = scope?.read ?? 'full'
  const { table, condition, args } = visibility(scope)
  const select = `SELECT seq,data FROM ${table} WHERE source=?${condition}`
  const current = db.prepare(select + ' AND seq=?')
  const row = current.get(key, ...args, sequence)
  if (!row) denied()
  const readRow = signalReader(db, key, read)
  const decode = (row: Parameters<typeof readRow>[0]) => {
    const signal = readRow(row)
    witness?.record(Number(row.seq),String(row.data),signal.withheld)
    return signal
  }
  const describe = projector(source.adapterId, read, project)
  const signal = decode(row)
  const anchor = describe(signal, sequence, 'anchor')
  const items = [anchor]
  const result: ContextResolution = { subscriptionId, sequence, source, read, items }
  const { event } = signal
  if (read !== 'full' || event.deleted || event.retained || event.kind === 'document') return result

  function reference(id: string | undefined, relation: 'parent' | 'root') {
    if (!id || id === event.id) return
    const row = db.prepare(select + ' AND native=?').get(key, ...args, id)
    if (!row) {
      if (relation === 'parent') result.incomplete = true
      return
    }
    const found = decode(row)
    if (relation === 'root' && found.event.threadId && found.event.threadId !== id) return
    items.push(describe(found, Number(row.seq), relation))
    if (!found.event.deleted && !found.event.retained && found.event.kind !== 'document') return found.event.threadId
  }
  const parentThread = reference(event.parentId, 'parent')
  const thread = event.threadId ?? parentThread
  if (thread !== event.parentId) reference(thread, 'root')

  function addNearby(windows: ReturnType<typeof nearby>[], relation: 'topic' | 'neighbor') {
    const older = windows.flatMap(window => window.older)
    const newer = windows.flatMap(window => window.newer)
    if (windows.length > 1) {
      older.sort((left, right) => Number(right.at) - Number(left.at) || Number(right.seq) - Number(left.seq))
      newer.sort((left, right) => Number(left.at) - Number(right.at) || Number(left.seq) - Number(right.seq))
    }
    const candidates = older.concat(newer).sort((left, right) =>
      Math.abs(Number(left.at) - anchor.at) - Math.abs(Number(right.at) - anchor.at))
    for (const candidate of candidates) {
      const next = Number(candidate.seq)
      if (items.some(item => item.sequence === next)) continue
      const row = current.get(key, ...args, next)
      if (!row) denied()
      items.push(describe(decode(row), next, relation))
      if (items.length === maxItems) break
    }
  }
  const replies = replyTables(db, !!scope?.range).map(index =>
    nearby(db, key, `${index.table} INDEXED BY ${index.indexed ? index.name : index.time}`, scope?.range, anchor,
      { field: parentId, id: event.id, ...(!index.indexed && { probe: result }) }))
  addNearby(replies, 'topic')
  if (items.length < maxItems) {
    const id = thread ?? event.parentId ?? event.id
    addNearby([nearby(db, key, table, scope?.range, anchor, { field: topic, id })], 'topic')
  }
  if (items.length === 1 && !result.incomplete && !event.parentId && !event.threadId) {
    addNearby([nearby(db, key, table, scope?.range, anchor)], 'neighbor')
  }
  return result
}

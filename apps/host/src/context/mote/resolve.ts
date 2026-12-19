import type { DatabaseSync } from 'node:sqlite'
import { readContextContent } from '@agentmux/client-ui/agent-markdown'
import type { ContextMessagePart, ContextRange, ContextResolution, ContextSignal, ContextSubscription } from '@agentmux/core'
import { preview, publicSignal, savedTime, signalReader, topic, visibility, type SignalRead } from '../human/signals.js'
import { sourceKey } from '../human/sources.js'
import { denied } from '../store.js'

type Item = ContextResolution['items'][number]
type Project = (adapterId: string, event: ContextSignal) => ContextMessagePart[] | undefined
const maxItems = 5

function prefix(value: string, limit: number) {
  if (value.length <= limit) return value
  const last = value.charCodeAt(limit - 1)
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit)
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
    const text = prefix(content.text, remaining)
    let truncated = text.length < content.text.length || content.media.length > attachments
    const media = content.media.slice(0, attachments).map(({ kind, name }) => {
      if (name && name.length > 256) truncated = true
      return { kind, ...(name && { name: prefix(name, 256) }) }
    })
    remaining -= text.length
    attachments -= media.length
    return { ...item, state: 'available', text, ...(truncated && { truncated: true }), ...(media.length && { media }) }
  }
}

function nearby(db: DatabaseSync, key: string, table: string, range: ContextRange | undefined, anchor: Item, topicId?: string) {
  const select = `SELECT seq,${savedTime} AS at FROM ${table} WHERE source=?` + (topicId ? ` AND ${topic}=?` : '')
  const args = topicId ? [key, topicId] : [key]
  function side(order: 'ASC' | 'DESC') {
    const newer = order === 'ASC'
    const op = newer ? '>' : '<'
    const tied = db.prepare(`${select} AND ${savedTime}=? AND seq${op}? ORDER BY seq ${order} LIMIT ?`)
      .all(...args, anchor.at, anchor.sequence, maxItems - 1)
    const left = maxItems - 1 - tied.length
    if (!left) return tied
    const edge = range ? ` AND ${savedTime}${newer ? '<' : '>='}?` : ''
    const bound = range ? [newer ? range.to : range.from] : []
    return tied.concat(db.prepare(`${select} AND ${savedTime}${op}?${edge} ORDER BY at ${order},seq ${order} LIMIT ?`)
      .all(...args, anchor.at, ...bound, left))
  }
  return side('DESC').concat(side('ASC')).sort((left, right) =>
    Math.abs(Number(left.at) - anchor.at) - Math.abs(Number(right.at) - anchor.at))
}

export function resolveContext(db: DatabaseSync, subscription: ContextSubscription, sequence: number, project: Project): ContextResolution {
  const { source, subscriptionId, scope } = subscription
  const key = sourceKey(source)
  const read = scope?.read ?? 'full'
  const { table, condition, args } = visibility(scope)
  const select = `SELECT seq,data FROM ${table} WHERE source=?${condition}`
  const current = db.prepare(select + ' AND seq=?')
  const row = current.get(key, ...args, sequence)
  if (!row) denied()
  const decode = signalReader(db, key, read)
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
  const topicId = thread ?? event.parentId ?? event.id
  const replies = nearby(db, key, table, scope?.range, anchor, topicId)
  const related = !!event.parentId || !!event.threadId || replies.length > 0
  const candidates = related ? replies : nearby(db, key, table, scope?.range, anchor)
  for (const candidate of candidates) {
    if (items.length === maxItems) break
    const next = Number(candidate.seq)
    if (items.some(item => item.sequence === next)) continue
    const row = current.get(key, ...args, next)
    if (!row) denied()
    items.push(describe(decode(row), next, related ? 'topic' : 'neighbor'))
  }
  return result
}

import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { AgentMuxError, type ContextAround, type ContextAroundResult, type ContextQuery, type ContextQueryResult,
  type ContextReadScope, type ContextSignal, type ContextSource, type HumanSource } from '@agentmux/core'
import { preview, visibility } from './signals.js'
import { sourceKey } from './sources.js'

type Read = ContextReadScope['read']
type Row = Record<string, SQLOutputValue>
type Item = ContextQueryResult['items'][number]

function project(source: ContextSource, sequence: number, original: ContextSignal, read: Read): Item {
  const { truncated, ...event } = preview(original,read)
  return { ref:{ source,sequence },event,truncated }
}

function matches(event: ContextSignal, { range, mention, parentId, threadId }: ContextQuery) {
  return (!range || event.at >= range.from && event.at < range.to) &&
    (!mention || event.mentions?.includes(mention)) &&
    (!parentId || event.parentId === parentId) && (!threadId || event.threadId === threadId)
}

// Bound decoding independently of selectivity. In particular, a sparse filter can yield
// an empty page with a new through position. Only the next local candidate sets more.
const scanLimit = 100

export function query(db: DatabaseSync, input: ContextQuery, info: (source: ContextSource) => HumanSource): ContextQueryResult {
  const { after = 0, limit = 10, read = 'summary' } = input
  const sources = input.sources.map(source => info(source))
  const { table } = visibility(undefined,true)
  // SQLite merges the ordered (source,seq) seeks lazily. An IN-list with a global
  // ORDER BY can instead sort the entire suffix of each archive before applying LIMIT.
  const sql = sources.map((_,i) => `SELECT ${i} AS idx,seq,data FROM ${table} WHERE source=? AND seq>?`).join(' UNION ALL ')
  const args = sources.flatMap(({ source }) => [sourceKey(source),after])
  const rows = db.prepare(sql + ' ORDER BY seq LIMIT ?').iterate(...args,scanLimit+1)
  const items: Item[] = []
  let through = after, examined = 0
  for (const row of rows) {
    if (items.length === limit || examined === scanLimit) return { sources,items,through,more:true }
    through = Number(row.seq)
    examined++
    const event: ContextSignal = JSON.parse(String(row.data))
    if (matches(event,input)) items.push(project(sources[Number(row.idx)]!.source,through,event,read))
  }
  return { sources,items,through,more:false }
}

export function around(db: DatabaseSync, input: ContextAround, shared?: { read: Read }): ContextAroundResult {
  const { source,sequence } = input.ref
  const key = sourceKey(source)
  const { table } = visibility(undefined,!shared)
  const read = shared?.read ?? 'full'
  const select = `SELECT seq,data FROM ${table} WHERE source=? AND seq`
  const center = db.prepare(select+'=?').get(key,sequence)
  if (!center) throw new AgentMuxError('Check the exact source and use a current item reference.', 'INVALID_CONTROL_REQUEST')
  const item = (row: Row) => project(source,Number(row.seq),JSON.parse(String(row.data)),read)
  const before = input.before ?? (shared ? 0 : 2), after = input.after ?? (shared ? 0 : 2)
  const prior = db.prepare(select+'<? ORDER BY seq DESC LIMIT ?').all(key,sequence,before+1)
  const following = db.prepare(select+'>? ORDER BY seq LIMIT ?').all(key,sequence,after+1)
  return {
    items:[...prior.slice(0,before).reverse().map(item),item(center),...following.slice(0,after).map(item)],
    moreBefore:prior.length > before, moreAfter:following.length > after
  }
}

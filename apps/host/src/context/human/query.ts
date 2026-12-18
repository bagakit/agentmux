import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { AgentMuxError, type ContextAround, type ContextAroundResult, type ContextQuery, type ContextQueryResult,
  type ContextReadScope, type ContextSignal, type ContextSource, type HumanSource, type UserContextChannel } from '@agentmux/core'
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

export type NativeAccount = (source: ContextSource) => ReturnType<NonNullable<UserContextChannel['nativeAccount']>>

// Only compare sources explicitly selected for this local query. Earlier observations may
// be on a previous page. Probe the (source,native) indexes for an exact retained version.
function earlierCopy(db: DatabaseSync, table: string, sources: ContextSource[], identify?: NativeAccount) {
  if (!identify || sources.length === 1) return
  const identities = sources.map(source => {
    const account = identify(source)
    return account && JSON.stringify([account.namespace,account.accountId,source.channelId])
  })
  const peers = identities.map((key,i) => key
    ? sources.filter((_,j) => i !== j && identities[j] === key).map(sourceKey) : [])
  if (!peers.some(keys => keys.length)) return
  const prior = db.prepare(`SELECT data FROM ${table} WHERE source=? AND native=? AND seq<?`)
  return (index: number, event: ContextSignal, sequence: number, data: string) =>
    peers[index]!.some(key => {
      const candidate = prior.get(key,event.id,sequence)?.data
      if (typeof candidate !== 'string') return false
      if (candidate === data) return true
      try { return isDeepStrictEqual(JSON.parse(candidate),event) }
      catch { return false }
    })
}

// Bound decoding independently of selectivity. In particular, a sparse filter can yield
// an empty page with a new through position. Only the next local candidate sets more.
const scanLimit = 100

export function query(db: DatabaseSync, input: ContextQuery, info: (source: ContextSource) => HumanSource, identify?: NativeAccount): ContextQueryResult {
  const { after = 0, limit = 10, read = 'summary' } = input
  const sources = input.sources.map(source => info(source))
  const { table } = visibility(undefined,true)
  // SQLite merges the ordered (source,seq) seeks lazily. An IN-list with a global
  // ORDER BY can instead sort the entire suffix of each archive before applying LIMIT.
  const sql = sources.map((_,i) => `SELECT ${i} AS idx,seq,data FROM ${table} WHERE source=? AND seq>?`).join(' UNION ALL ')
  const args = sources.flatMap(({ source }) => [sourceKey(source),after])
  const rows = db.prepare(sql + ' ORDER BY seq LIMIT ?').iterate(...args,scanLimit+1)
  const duplicate = earlierCopy(db,table,input.sources,identify)
  const items: Item[] = []
  let through = after, examined = 0, copies = 0
  const page = (more: boolean) => ({ sources,items,through,more,...(copies && { copies }) })
  for (const row of rows) {
    if (items.length === limit || examined === scanLimit) return page(true)
    through = Number(row.seq)
    examined++
    const data = String(row.data)
    const event: ContextSignal = JSON.parse(data)
    const index = Number(row.idx)
    if (!matches(event,input)) continue
    if (duplicate?.(index,event,through,data)) copies++
    else items.push(project(sources[index]!.source,through,event,read))
  }
  return page(false)
}

export function adjacentSignals(db: DatabaseSync, key: string, sequence: number, before: number, after: number, personal = false) {
  const { table } = visibility(undefined,personal)
  const select = `SELECT seq,data FROM ${table} WHERE source=? AND seq`
  const prior = before ? db.prepare(select+'<? ORDER BY seq DESC LIMIT ?').all(key,sequence,before) : []
  const following = after ? db.prepare(select+'>? ORDER BY seq LIMIT ?').all(key,sequence,after) : []
  return { prior,following }
}

export function around(db: DatabaseSync, input: ContextAround, shared?: { read: Read }): ContextAroundResult {
  const { source,sequence } = input.ref
  const key = sourceKey(source)
  const { table } = visibility(undefined,!shared)
  const read = shared?.read ?? 'full'
  const center = db.prepare(`SELECT seq,data FROM ${table} WHERE source=? AND seq=?`).get(key,sequence)
  if (!center) throw new AgentMuxError('Check the exact source and use a current item reference.', 'INVALID_CONTROL_REQUEST')
  const item = (row: Row) => project(source,Number(row.seq),JSON.parse(String(row.data)),read)
  const before = input.before ?? (shared ? 0 : 2), after = input.after ?? (shared ? 0 : 2)
  const { prior,following } = adjacentSignals(db,key,sequence,before+1,after+1,!shared)
  return {
    items:[...prior.slice(0,before).reverse().map(item),item(center),...following.slice(0,after).map(item)],
    moreBefore:prior.length > before, moreAfter:following.length > after
  }
}

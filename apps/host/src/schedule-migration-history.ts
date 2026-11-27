import { AgentMuxError, continuousProgressRequestDigest } from '@agentmux/core'
import { unconfirmedScheduleHistory, type ScheduleHistoryQuery, type ScheduleHistoryReading } from '@agentmux/core/schedule-rpc'

type Reader = (query: ScheduleHistoryQuery) => ScheduleHistoryReading | undefined | Promise<ScheduleHistoryReading | undefined>

/** Keep each receipt with its exact journal and traverse newest pages first. */
export async function readMigratedScheduleHistory(query: ScheduleHistoryQuery, boundary: number, direct: Reader, thread: Reader): Promise<ScheduleHistoryReading> {
  if (query.to <= boundary) return await direct(query) ?? unconfirmedScheduleHistory(query)
  if (query.from >= boundary) return await thread(query) ?? unconfirmedScheduleHistory(query)

  const { cursor, ...window } = query
  const scope = continuousProgressRequestDigest([window, boundary])
  const encode = (source: 'direct' | 'thread', next: string | null) =>
    Buffer.from(JSON.stringify([scope, source, next]), 'utf8').toString('base64url')
  let source: 'direct' | 'thread' = 'thread', next: string | null = null
  if (cursor) {
    try {
      const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
      if (!Array.isArray(value) || value.length !== 3 || value[0] !== scope ||
          value[1] !== 'direct' && value[1] !== 'thread' || value[2] !== null && typeof value[2] !== 'string')
        throw new Error('Original history cursor mismatch')
      source = value[1]
      next = value[2]
    } catch {
      throw new AgentMuxError('This cursor has no confirmed migration boundary. Read the original time range again.', 'INVALID_CONTROL_REQUEST')
    }
  }
  const from = source === 'direct' ? window.from : boundary
  const to = source === 'direct' ? boundary : window.to
  const subQuery = { ...window, from, to, ...(next === null ? {} : { cursor: next }),
    ...(window.bucketStarts ? { bucketStarts: [from, ...window.bucketStarts.filter(start => from < start && start < to)] } : {}) }
  const read = source === 'direct' ? direct : thread
  const page = await read(subQuery) ?? unconfirmedScheduleHistory(subQuery)
  const buckets = page.buckets?.map(bucket => {
    const starts = window.bucketStarts!
    const end = starts.findIndex(start => bucket.from < start)
    return { ...bucket, from: starts[end < 0 ? starts.length - 1 : end - 1]!, to: starts[end] ?? window.to }
  })
  const nextCursor = page.nextCursor ? encode(source, page.nextCursor)
    : source === 'thread' ? encode('direct', null) : null
  return { ...page, ...(buckets === undefined ? {} : { buckets }), nextCursor }
}

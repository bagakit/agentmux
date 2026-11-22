import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { validateScheduleRpcResult, type ScheduleHistoryQuery, type ScheduleHistoryBucket, type ScheduleHistoryGroup } from '@agentmux/core/schedule-rpc'
import type { ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import { api } from './api'
import { createCalendarPreview, type CalendarForecast, type CalendarPreviews } from './mote-calendar-preview'
import type { CalendarReceiptRow } from './mote-calendar-range'

type PublicationBucket = { count: number; firstAt: number; lastAt: number }
type Snapshot = CalendarReceiptRow & { version: string; lastAt: number | null; incomplete: boolean }
type ReceiptWindow = {
  range: string
  rows: Map<string, Snapshot>
  partial: number
  preview: ReturnType<typeof createCalendarPreview>
}
const empty: CalendarPreviews = new Map()
function mergePage(into: Map<number, ScheduleHistoryGroup[]>, buckets: ScheduleHistoryBucket[]) {
  for (const bucket of buckets) {
    const groups = into.get(bucket.from) ?? []
    for (const part of bucket.groups) {
      const match = groups.find(item => item.delivery === part.delivery && item.nativeState === part.nativeState)
      if (match) {
        if (match.originalLabel !== part.originalLabel) match.originalLabel = null
        match.count += part.count
        match.firstAt = Math.min(match.firstAt, part.firstAt)
        match.lastAt = Math.max(match.lastAt, part.lastAt)
      } else groups.push({ ...part })
    }
    into.set(bucket.from, groups)
  }
}

/** Summaries are scoped to the displayed grid. Advancing the clock or selecting a
 * cell does not reread the month. A new receipt invalidates only its schedule's tail. */
export function useCalendarReceipts(records: readonly ContinuousProgressLoop[], starts: number[], to: number, scope: string,
  visible: boolean, enabled: boolean, forecasts: CalendarForecast, dueLabel: (record: ContinuousProgressLoop) => string) {
  const range = JSON.stringify([scope, starts, to])
  const from = starts[0] ?? to
  const observations = useMemo(() => JSON.stringify(records.map(record => {
    const lastAt = record.lastInputRef?.futureIntent.occurrenceAt ?? record.lastOccurrenceAt ?? null
    if (lastAt === null || lastAt < from || lastAt >= to) return [record.loopId, lastAt !== null && lastAt >= to ? to : null, null, null, record.revision]
    return [record.loopId, lastAt, record.lastInputRef?.inputKey, record.lastOutcome, record.revision]
  })), [records, from, to])
  const current = useRef<ReceiptWindow | undefined>(undefined)
  const [observed, setObserved] = useState<{ range: string; cells: CalendarPreviews; partial: boolean }>()
  const publish = useCallback((window: ReceiptWindow) => {
    setObserved({ range: window.range, cells: window.preview.snapshot(), partial: window.partial > 0 })
  }, [])
  const [attempt, retry] = useState(0)
  const reopened = useRef(false)
  const [busy, setBusy] = useState(false)
  useLayoutEffect(() => {
    if (!visible) return
    const existing = current.current
    const rows = existing?.range === range ? existing.rows : new Map<string, Snapshot>()
    const ids = new Set(records.map(record => record.loopId))
    for (const id of rows.keys()) if (!ids.has(id)) rows.delete(id)
    const preview = createCalendarPreview(records, forecasts, rows, dueLabel)
    const partial = [...rows.values()].filter(row => row.incomplete).length
    if (existing?.range === range) {
      existing.preview = preview
      existing.partial = partial
    } else current.current = { range, rows, partial, preview }
    publish(current.current!)
  }, [range, visible, records, forecasts, dueLabel, publish])
  useEffect(() => {
    const owner = current.current
    if (!enabled || !owner || owner.range !== range || !starts.length) { reopened.current = true; setBusy(false); return }
    const window: ReceiptWindow = owner
    const renew = reopened.current
    reopened.current = false
    let cancelled = false
    const { rows } = window
    const queue = (JSON.parse(observations) as [string, number | null, ...unknown[]][]).map(marker => ({
      id: marker[0], lastAt: marker[1], version: JSON.stringify(marker),
    }))
    const jobs = queue.filter(job => renew || job.version !== rows.get(job.id)?.version || rows.get(job.id)?.incomplete)
    const isCurrent = () => !cancelled && current.current === window
    let jobIndex = 0
    setBusy(jobs.length > 0)
    async function worker() {
      for (let job = jobs[jobIndex++]; job && isCurrent(); job = jobs[jobIndex++]) {
        const { id, version, lastAt } = job
        const prior = rows.get(id)
        const earliest = !renew && prior && !prior.incomplete && prior.lastAt !== null && lastAt !== null
          ? Math.min(prior.lastAt, lastAt) : -Infinity
        const later = starts.findIndex(start => start > earliest)
        const first = later < 0 ? starts.length - 1 : Math.max(0, later - 1)
        const boundaries = starts.slice(first)
        const buckets = new Map<number, ScheduleHistoryGroup[]>()
        const publications = new Map<number, PublicationBucket>()
        let cursor: string | null = null
        let incomplete = false
        try {
          do {
            const query: ScheduleHistoryQuery = { scheduleId: id, from: boundaries[0]!, to, bucketStarts: boundaries, ...(cursor ? { cursor } : {}) }
            const page = validateScheduleRpcResult('schedule.history', await api.schedule.history(query), query)
            if (!isCurrent()) return
            if (!page.buckets) { incomplete = true; break }
            mergePage(buckets, page.buckets)
            for (const publication of page.publicationBuckets ?? []) publications.set(publication.from, publication)
            if (page.coverage === 'unconfirmed') incomplete = true
            cursor = page.nextCursor
          } while (cursor)
        } catch { incomplete = true }
        if (!isCurrent()) return
        const merged = new Map(prior?.buckets)
        const mergedPublications = new Map(prior?.publications)
        if (!incomplete) for (const start of boundaries) { merged.delete(start); mergedPublications.delete(start) }
        // Partial reads do not replace previously confirmed complete buckets.
        for (const [key, value] of buckets) if (!incomplete || !merged.has(key)) merged.set(key, value)
        for (const [key, value] of publications) if (!incomplete || !mergedPublications.has(key)) mergedPublications.set(key, value)
        const next = { version, lastAt, buckets: merged, publications: mergedPublications, incomplete }
        const changed = window.preview.update(id, prior, next)
        if (changed === undefined) continue
        rows.set(id, next)
        const partial = Number(incomplete) - Number(prior?.incomplete === true)
        window.partial += partial
        if (changed || partial) publish(window)
      }
    }
    void Promise.all(Array.from({ length: Math.min(4, jobs.length) }, worker)).then(() => { if (isCurrent()) setBusy(false) })
    return () => { cancelled = true }
  }, [range, observations, starts, to, enabled, attempt, publish])
  const view = observed?.range === range ? observed : undefined
  return { cells: view?.cells ?? empty, busy, partial: view?.partial === true, retry: () => retry(n => n + 1) }
}

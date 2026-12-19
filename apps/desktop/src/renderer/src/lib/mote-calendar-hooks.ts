import type { AutomationHookBucket, AutomationHookParamsMap, AutomationHookReceipt } from '@agentmux/core'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import type { ScheduleOccurrenceWindow } from '@agentmux/core/schedule-calendar'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { forGrant, readContext } from './context-observation'
import { api } from './api'
import type { CalendarPreviews } from './mote-calendar-preview'
import type { CalendarCellLine } from './mote-calendar-range'

type OpenRange = { first: number; next: number | null }

// Only coalesce intervals proved contiguous by a page. A Home can have gaps in
// its receipt IDs and several refresh bursts can leave multiple unopened gaps.
function includePage(opened: OpenRange[] = [], first: number, next: number | null) {
  const ranges: OpenRange[] = []
  for (const page of [...opened, { first, next }].sort((a, b) => b.first - a.first)) {
    const last = ranges.at(-1)
    if (!last || (last.next !== null && last.next > page.first)) ranges.push({ ...page })
    else if (last.next !== null && (page.next === null || page.next < last.next)) last.next = page.next
  }
  return ranges
}

type History = {
  key: string
  buckets: ReadonlyMap<number, AutomationHookBucket>
  events: AutomationHookReceipt[]
  next: number | null
  opened?: OpenRange[]
  refreshFailed?: boolean
  failedPage?: number
}
const empty = { events: [], buckets: new Map<number, AutomationHookBucket>(), next: null }

function unfinished({ execution }: AutomationHookReceipt) {
  return execution?.status === 'pending' || execution?.status === 'accepted' || execution?.status === 'unknown'
}

/** The grid only asks for counts. Only an open period reads the original receipts.
 * Recheck on a committed activity change as well as on entry or foreground. */
export function useCalendarHooks(target: MotePreferencesTarget | null, { from, to }: ScheduleOccurrenceWindow,
  visible: boolean, now: number, refreshId: number, bucketStarts?: number[]) {
  const key = target?.expectedResource.hostId === 'local' && from <= now
    ? JSON.stringify({ target, from, to, bucketStarts }) : undefined
  const [history, setHistory] = useState<History>()
  const [busy, setBusy] = useState(false)
  const request = useRef<((before?: number) => void) | undefined>(undefined)
  const snapshot = useEffectEvent(() => history?.key === key ? history : undefined)
  useEffect(() => {
    if (!key || !visible) return
    const query = JSON.parse(key) as AutomationHookParamsMap['automation.history']
    let current = true, pending = false, queued = false

    // New arrivals can push unfinished inputs off the first page. Recheck only
    // opened rows, in page-sized groups, without advancing the browsing cursor.
    async function recheckOlder(opened: AutomationHookReceipt[], boundary: number, pageSize: number,
      receipts: Map<number, AutomationHookReceipt>) {
      const older = opened.filter(item => item.id < boundary).sort((a, b) => b.id - a.id)
      let failed = false
      for (let i = 0; current && i < older.length; i++) {
        const first = older[i]!
        if (!unfinished(first)) continue
        if (document.hidden) return true
        let end = Math.min(older.length, i + pageSize)
        while (end > i + 1 && !unfinished(older[end - 1]!)) end--
        try {
          // before is exclusive. Anchor at this exact ID even across a gap in loaded pages.
          const { events } = await api.automation.call('automation.history', { ...query, before: first.id + 1, limit: end - i })
          for (const item of events) if (receipts.has(item.id)) receipts.set(item.id, item)
          if (events[0]?.id !== first.id) failed = true
          const last = events.at(-1)
          while (last && i + 1 < end && older[i + 1]!.id >= last.id) i++
        } catch {
          failed = true
          i = end - 1
        }
      }
      return failed
    }

    const read = async (before?: number) => {
      if (document.hidden) return
      if (pending) {
        if (before === undefined) queued = true
        return
      }
      pending = true
      setBusy(true)
      const prior = snapshot()
      try {
        const { events, next, buckets } = await api.automation.call('automation.history', { ...query, ...(before !== undefined ? { before } : {}) })
        if (!current) return
        if (query.bucketStarts) return setHistory({ key, events, next, buckets: new Map(buckets.map(bucket => [bucket.from, bucket])) })
        const receipts = new Map(prior?.events.map(item => [item.id, item]))
        const opened = includePage(prior?.opened, before ?? events[0]?.id ?? 0, next)
        for (const item of events) receipts.set(item.id, item)
        const refreshFailed = before === undefined
          ? !!prior && next !== null && await recheckOlder(prior.events, next, events.length, receipts)
          : !!prior?.refreshFailed
        if (current) setHistory({ key, events: [...receipts.values()], buckets: empty.buckets, refreshFailed,
          opened, next: opened[0]?.next ?? null })
      } catch {
        if (current) setHistory({ ...(prior ?? empty), key, ...(before === undefined ? { refreshFailed: true } : { failedPage: before }) })
      } finally {
        pending = false
        if (current) {
          setBusy(false)
          if (queued) setTimeout(refresh, 0)
        }
      }
    }
    // Let React publish an older page before merging a concurrent head refresh.
    const refresh = () => { queued = false; if (current) void read() }
    request.current = read
    const matches = forGrant(query.target)
    const release = readContext(change => change.kind === 'activity' && matches(change), () => read())
    document.addEventListener('visibilitychange', refresh)
    return () => {
      current = false
      release()
      request.current = undefined
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [key, visible, refreshId])
  const held = key && history?.key === key ? history : undefined
  const next = held?.failedPage === undefined ? held?.next : null
  return { ...(held ?? empty), available: visible && !!key, busy: visible && !!key && (busy || !held),
    failed: !!held?.refreshFailed || held?.failedPage !== undefined,
    retry: () => request.current?.(held?.failedPage), more: next == null ? undefined : () => request.current?.(next) }
}

export type CalendarPreviewLine = CalendarCellLine | {
  record?: undefined; at: number; lastAt: number; recorded: number; text: string; planned?: undefined; attention?: undefined
}

export function calendarPreviewAt(at: number, schedules: CalendarPreviews, hooks: History['buckets']) {
  const preview = schedules.get(at), bucket = hooks.get(at)
  if (!bucket) return preview
  const lines: CalendarPreviewLine[] = [...(preview?.lines ?? [])]
  // Keep both sources discoverable on busy days without displacing alerts.
  if (lines.length === 3 && !lines[2]?.attention) lines.pop()
  if (lines.length < 3) lines.push({ at: bucket.firstAt, lastAt: bucket.lastAt, recorded: bucket.count, text: 'Chat events' })
  lines.sort((a, b) => Number(!!b.attention) - Number(!!a.attention) || a.at - b.at)
  return { lines, count: (preview?.count ?? 0) + 1, recorded: (preview?.recorded ?? 0) + bucket.count }
}

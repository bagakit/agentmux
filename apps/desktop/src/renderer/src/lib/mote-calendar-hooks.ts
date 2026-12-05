import type { AutomationHookBucket, AutomationHookParamsMap, AutomationHookReceipt } from '@agentmux/core'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import type { ScheduleOccurrenceWindow } from '@agentmux/core/schedule-calendar'
import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import type { CalendarPreviews } from './mote-calendar-preview'
import type { CalendarCellLine } from './mote-calendar-range'

type History = {
  key: string
  buckets: ReadonlyMap<number, AutomationHookBucket>
  events: AutomationHookReceipt[]
  next: number | null
  failed?: { before?: number | undefined }
}
const empty = { events: [], buckets: new Map<number, AutomationHookBucket>(), next: null }

/** The grid only asks for counts. Only an open period reads the original receipts.
 * Delivery can precede the Hook write, so recheck on entry, foreground or explicit refresh. */
export function useCalendarHooks(target: MotePreferencesTarget | null, { from, to }: ScheduleOccurrenceWindow,
  visible: boolean, now: number, refreshId: number, bucketStarts?: number[]) {
  const key = target?.expectedResource.hostId === 'local' && from <= now
    ? JSON.stringify({ target, from, to, bucketStarts }) : undefined
  const [history, setHistory] = useState<History>()
  const [busy, setBusy] = useState(false)
  const request = useRef<((before?: number) => void) | undefined>(undefined)
  useEffect(() => {
    if (!key || !visible) return
    const query = JSON.parse(key) as AutomationHookParamsMap['automation.history']
    let current = true, pending = false
    const read = async (before?: number) => {
      if (pending || document.hidden) return
      pending = true
      setBusy(true)
      try {
        const { events, next, buckets } = await api.automation.call('automation.history', { ...query, ...(before !== undefined ? { before } : {}) })
        if (!current) return
        setHistory(previous => {
          const prior = previous?.key === key ? previous : undefined
          if (query.bucketStarts) return { key, events, next, buckets: new Map(buckets.map(bucket => [bucket.from, bucket])) }
          // Reloading the latest page must not discard already opened older receipts.
          const receipts = new Map(prior?.events.map(item => [item.id, item]))
          const overlap = events.some(item => receipts.has(item.id))
          for (const item of events) receipts.set(item.id, item)
          return { key, events: [...receipts.values()], buckets: empty.buckets,
            next: before === undefined && prior && overlap ? prior.next : next }
        })
      } catch {
        if (current) setHistory(previous => ({ ...(previous?.key === key ? previous : empty), key, failed: { before } }))
      } finally {
        pending = false
        if (current) setBusy(false)
      }
    }
    const refresh = () => { void read() }
    request.current = read
    refresh()
    document.addEventListener('visibilitychange', refresh)
    return () => {
      current = false
      request.current = undefined
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [key, visible, refreshId])
  const held = key && history?.key === key ? history : undefined
  return { ...(held ?? empty), available: visible && !!key, busy: visible && !!key && (busy || !held), failed: held?.failed,
    retry: () => request.current?.(held?.failed?.before), more: () => request.current?.(held?.next ?? undefined) }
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
  if (lines.length < 3) lines.push({ at: bucket.firstAt, lastAt: bucket.lastAt, recorded: bucket.count, text: 'Context ready' })
  lines.sort((a, b) => Number(!!b.attention) - Number(!!a.attention) || a.at - b.at)
  return { lines, count: (preview?.count ?? 0) + 1, recorded: (preview?.recorded ?? 0) + bucket.count }
}

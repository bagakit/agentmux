import { useEffect, useState } from 'react'
import type { Message, useInboxPages } from './inboxPages'

export type HistoryPage = ReturnType<typeof useInboxPages<Message, number>>

/** Walk the current local cursor only. A new filter or first page stops the next read. */
export function useEarlierPages<Row, Cursor>(page: ReturnType<typeof useInboxPages<Row, Cursor>>, { scope, count, limit, found }: {
  scope: string; count: number; limit: number; found?(appended: Row[]): void
}, hidden = false) {
  const [scan, update] = useState<{
    scope: string; first: Row | undefined; count: number; after: Cursor; remaining: number; from: number
  }>()
  const pending = !hidden && scan && scan.scope === scope && scan.first === page.items[0] && !page.error
  const paused = pending && scan.remaining === 0 && scan.after === page.next
  useEffect(() => {
    if (!scan) return
    if (!pending || (!scan.remaining && page.next !== scan.after)) { update(undefined); return }
    if (page.busy || page.next === scan.after) return
    if (count > scan.count) found?.(page.items.slice(scan.from))
    else if (page.next !== null && count === scan.count) {
      update({ ...scan, after: page.next, remaining: scan.remaining - 1 })
      if (scan.remaining > 1) page.more()
      return
    }
    update(undefined)
  }, [scan, pending, page, count, found])
  function start(retry: boolean) {
    if (page.busy || (!retry && (page.error || page.next === null))) return
    // A retry repeats only the failed read. Keep the result jump, never
    // authorize additional pages on the strength of a previous search.
    if (page.next !== null) {
      update({ scope, first: page.items[0], from: page.items.length, count, after: page.next, remaining: retry ? 1 : limit })
    }
    if (retry) page.retry()
    else page.more()
  }
  return {
    running: !!pending && !paused, paused,
    stop: () => update(undefined),
    start: () => start(false),
    retry: () => start(true)
  }
}

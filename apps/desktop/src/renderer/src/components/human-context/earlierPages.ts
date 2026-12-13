import { useEffect, useState } from 'react'
import type { Message, useInboxPages } from './inboxPages'

export type HistoryPage = ReturnType<typeof useInboxPages<Message, number>>

/** A search walks the open chat's existing local cursor. Changing the filter,
 * closing the thread or starting a fresh first page stops the next read. */
export function useEarlierPages(page: HistoryPage, scope: string, count: number, limit: number, found?: (added: number) => void) {
  const [scan, update] = useState<{
    scope: string; first: Message | undefined; count: number; after: number; remaining: number
  }>()
  const pending = scan && scan.scope === scope && scan.first === page.items[0] && !page.error
  const paused = pending && scan.remaining === 0 && scan.after === page.next
  useEffect(() => {
    if (!scan) return
    if (!pending) { update(undefined); return }
    if (page.busy || page.next === scan.after) return
    if (count > scan.count) found?.(count - scan.count)
    else if (page.next !== null && count === scan.count) {
      update({ ...scan, after: page.next, remaining: scan.remaining - 1 })
      if (scan.remaining > 1) page.more()
      return
    }
    update(undefined)
  }, [scan, pending, page, count, found])
  return {
    running: !!pending && !paused, paused,
    stop: () => update(undefined),
    start() {
      if (page.busy || page.next === null || page.error) return
      update({ scope, first: page.items[0], count, after: page.next, remaining: limit })
      page.more()
    }
  }
}

import { useLayoutEffect, useRef, useState } from 'react'
import { createConversationDisclosures } from '@agentmux/client-ui/components/ConversationParts'
import { useMessageWindow } from './messageWindow'
import type { Message } from './inboxPages'

export type Anchor = { id: string; offset: number }
type Reading = {
  revision: string; query: string; hooks: boolean; expanded: boolean
  selected: string | undefined; stream: Anchor | undefined; thread: Anchor | undefined
  filteredHit: string | undefined
  reveal?: Anchor | undefined
}

/** One inbox lifetime. Keep navigation hints only. The Host supplies fresh
 * records on every switch, including the original message behind a reply. */
export function createReadingMemory() {
  const visits = new Map<string, Reading>()
  return {
    disclosures: createConversationDisclosures(),
    restore(key: string, revision: string) {
      const visit = visits.get(key)
      return visit?.revision === revision ? visit : undefined
    },
    remember(key: string, visit: Reading) {
      visits.delete(key)
      visits.set(key, visit)
      // A convenience for recent conversations, never a limit on reading.
      if (visits.size > 32) visits.delete(visits.keys().next().value!)
    }
  }
}

// Rows are in visual order. Locate the first intersecting message, without
// enumerating all of the earlier pages on each scroll frame.
function visibleAnchor(log: HTMLElement, entries: HTMLElement): Anchor | undefined {
  const top = log.getBoundingClientRect().top
  let low = 0
  let high = entries.children.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (entries.children[mid]!.getBoundingClientRect().bottom > top) high = mid
    else low = mid + 1
  }
  const row = entries.children[low] as HTMLElement | undefined
  const body = row?.lastElementChild
  if (!row?.dataset.messageId || !body) return
  return { id: row.dataset.messageId, offset: body.getBoundingClientRect().top - top }
}

type Jump = 'Latest' | 'New messages'

/** A day divider can move independently of its message, and edits can be
 * inserted on either side. Pin the message itself, never the list height. */
export function useReadingPosition(mode: 'chat' | 'thread' | 'archive', rows: Message[], scope?: string, saved?: Anchor, landing?: Anchor,
  collapsed?: ReadonlyMap<string, string>, hasNewer = false) {
  const log = useRef<HTMLDivElement>(null)
  const entries = useRef<HTMLDivElement>(null)
  const window = useMessageWindow(log,rows)
  const virtual = window.virtual
  const anchor = useRef(saved)
  const previousScope = useRef(scope)
  const previousLanding = useRef<Anchor | undefined>(undefined)
  const top = useRef(0)
  const tail = useRef<Message | undefined>(undefined)
  const [jump, setJump] = useState<Jump>()

  function latest() {
    anchor.current = undefined
    const view = log.current
    if (view) {
      view.scrollTop = view.scrollHeight
      top.current = view.scrollTop
    }
    setJump(undefined)
  }

  function scroll(view: HTMLElement) {
    // Ignore programmatic corrections, including the initial jump to latest.
    if (!entries.current || !view.clientHeight || top.current === view.scrollTop) return
    const upward = view.scrollTop < top.current
    top.current = view.scrollTop
    const above = view.scrollHeight - view.scrollTop - view.clientHeight > 2
    // The archive appends older hits. Reaching the end never opts into following them.
    anchor.current = above || hasNewer || mode === 'archive' ? visibleAnchor(view, entries.current) : undefined
    setJump(last => above ? last ?? 'Latest' : undefined)
    return upward
  }

  useLayoutEffect(() => {
    if (scope !== previousScope.current) {
      previousScope.current = scope
      anchor.current = undefined
      tail.current = undefined
      setJump(undefined)
    }
    // An explicit jump overrides the automatic bottom-follow only once.
    // Further scrolls and resizes use the reader's current position.
    if (landing !== previousLanding.current) {
      previousLanding.current = landing
      if (landing) anchor.current = landing
    }
    const lead = anchor.current && collapsed?.get(anchor.current.id)
    if (lead && anchor.current) anchor.current = { ...anchor.current, id: lead }
    const view = log.current
    const list = entries.current
    if (!view || !list || !rows.length) return
    const current = rows.at(-1)!
    const previous = tail.current
    tail.current = current
    let arrived = !!previous && current.id !== previous.id && (current.at > previous.at ||
      current.at === previous.at && current.sequence > previous.sequence)
    let openAtRoot = mode === 'thread' && !previous

    let frame = 0
    function restore() {
      if (!view || !list || !view.clientHeight) return
      const target = anchor.current
      if (target) {
        const index = rows.findIndex(row => row.id === target.id)
        if (index < 0) return // Still seeking the saved row.
        const body = (virtual ? list.querySelector('[data-index="' + index + '"]') : list.children[index])?.lastElementChild
        if (!body) {
          // A prepend or a search jump can move the anchor outside the mounted
          // interval. Seek by version once, then correct its measured offset.
          if (virtual && !frame) {
            virtual.scrollToIndex(index,{align:'center'})
            top.current = view.scrollTop
            frame = requestAnimationFrame(restore)
          }
          return
        }
        view.scrollTop += body.getBoundingClientRect().top - view.getBoundingClientRect().top - target.offset
      } else if (!openAtRoot && mode !== 'archive') {
        view.scrollTop = view.scrollHeight
      } else {
        // Threads open at their root and archive searches at their first hit.
        view.scrollTop = 0
        anchor.current = visibleAnchor(view, list)
      }
      top.current = view.scrollTop
      const above = view.scrollHeight - view.scrollTop - view.clientHeight > 2
      const notify = arrived
      setJump(last => !above ? undefined : notify ? 'New messages' : last ?? 'Latest')
      arrived = openAtRoot = false
    }
    restore()
    // The inbox may have been hidden while collecting, or media may have
    // expanded after the commit. Both paths reuse the same anchor.
    const observer = new ResizeObserver(restore)
    observer.observe(view)
    observer.observe(list.parentElement!)
    return () => { observer.disconnect(); if (frame) cancelAnimationFrame(frame) }
  }, [rows, scope, mode, landing, virtual, collapsed])

  function pinVisible() {
    const view = log.current
    const list = entries.current
    if (view?.clientHeight && list) anchor.current = visibleAnchor(view, list) ?? anchor.current
  }

  return { log, entries, anchor, scroll, latest, jump, window, pinVisible }
}

import { useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react'
import { allocateFocusLaneColumns, type FocusLaneCounts, type FocusLaneLayout, type FocusLaneMetrics } from '../lib/focus-lane-layout'
import type { FocusReplyLines } from '../../../shared/focus-preferences'

/** Local, disposable presentation state; Session facts and card order stay with the caller. */
export function FocusLaneGroups({ counts, metrics, list = false, alignCards = false, replyLines = 2, children, groupsRef }: {
  list?: boolean; alignCards?: boolean; counts: FocusLaneCounts; metrics: FocusLaneMetrics; children(layout: FocusLaneLayout): ReactNode
  replyLines?: FocusReplyLines; groupsRef?: RefObject<HTMLDivElement | null>
}) {
  const previous = useRef<FocusLaneLayout | undefined>(undefined)
  const pressedSession = useRef<string | undefined>(undefined)
  const [attention, working, results, idle] = counts
  const { width, padding, gap, cardGap } = metrics
  const layout = useMemo(() => allocateFocusLaneColumns([attention, working, results, idle], { width, padding, gap, cardGap, replyLines }, previous.current, list, alignCards), [list, alignCards, attention, working, results, idle, width, padding, gap, cardGap, replyLines])
  useLayoutEffect(() => { if (!list) previous.current = layout }, [layout, list])
  return <div ref={groupsRef} className="focus-project-lanes__groups" data-focus-lane-layout={list ? 'list' : 'cards'}
    data-focus-card-slots={layout.slots} data-focus-max-rows={layout.maxRows}
    onPointerDownCapture={event => {
      if (event.button === 0) pressedSession.current = (event.target as Element).closest<HTMLElement>('.focus-context[data-session-id]')?.dataset.sessionId
    }}
    onPointerCancelCapture={() => { pressedSession.current = undefined }}
    onClickCapture={event => {
      const pressed = pressedSession.current
      pressedSession.current = undefined
      if (event.detail > 0 && pressed && pressed !== (event.target as Element).closest<HTMLElement>('.focus-context[data-session-id]')?.dataset.sessionId) {
        event.preventDefault()
        event.stopPropagation()
      }
    }}>{children(layout)}</div>
}

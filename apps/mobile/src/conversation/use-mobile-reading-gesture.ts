import { useRef, useState, type RefObject, type TouchEvent, type WheelEvent } from 'react'
import { conversationDirectionCursor, createConversationDirectionProgress, useConversationReadAhead } from '@agentmux/client-ui/use-conversation-read-ahead'
import type { useHostedConversation } from './use-hosted-conversation'

type Direction = 'earlier' | 'newer'
type Reading = ReturnType<typeof useHostedConversation>

function edgeDistance(node: HTMLElement, direction: Direction, delta = 0): number {
  const top = Math.max(0, node.scrollTop + delta)
  return direction === 'earlier' ? top : node.scrollHeight - node.clientHeight - top
}
function nearEdge(node: HTMLElement, direction: Direction, screens: number, delta = 0): boolean {
  return node.clientHeight > 0 && edgeDistance(node, direction, delta) <= screens * node.clientHeight
}

/** Only real directional input can start a demand. Layout can advance its finite page reserve. */
export function useMobileReadingGesture(reading: Reading, identity: string, active: boolean,
  feed: RefObject<HTMLDivElement | null>, pauseFollowing: () => void) {
  const touch = useRef<{ x: number; y: number; identity: string } | null>(null)
  const frame = reading.frame
  const [directionProgress] = useState(createConversationDirectionProgress)
  const canRead = (direction: Direction) => {
    const operation = direction === 'earlier' ? 'older' : 'newer'
    return !reading.held && reading.failedOperation !== operation && Boolean(conversationDirectionCursor(frame, operation)) &&
      !directionProgress.isStalled(direction, frame?.window)
  }
  const ahead = useConversationReadAhead({
    identity, active, loading: reading.reading, frame,
    canRead,
    readableReserve: direction => {
      const node = feed.current
      return node && node.clientHeight > 0
        ? { distance: Math.max(0, edgeDistance(node, direction)), target: node.clientHeight * 3, extent: node.scrollHeight }
        : null
    },
    read: (direction, _continuation, allowWindowShift) => {
      if (!frame) return null
      const preserveCurrent = !allowWindowShift
      if (preserveCurrent && reading.windowFullDirection === direction) return null
      const next = reading.readDirection(direction === 'earlier' ? 'older' : 'newer', frame, undefined, preserveCurrent)
      if (!next) return null
      pauseFollowing()
      return next.then(receipt => directionProgress.accept(direction, frame, receipt))
    }
  })
  function move(node: HTMLElement, delta: number) {
    if (!delta) return
    const direction = delta < 0 ? 'earlier' : 'newer'
    const full = reading.windowFullDirection === direction
    const atEdge = full && edgeDistance(node, direction) <= 1 &&
      edgeDistance(node, direction === 'earlier' ? 'newer' : 'earlier') > 1
    if (!canRead(direction) || (full ? !atEdge : !nearEdge(node, direction, 2, delta))) {
      ahead.cancel()
      return
    }
    ahead.request(direction, { force: true, allowWindowShift: atEdge })
  }
  return {
    cancel: ahead.cancel,
    onWheel(event: WheelEvent<HTMLDivElement>) {
      if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
      const unit = event.deltaMode === 2 ? event.currentTarget.clientHeight : event.deltaMode === 1 ? 16 : 1
      move(event.currentTarget, event.deltaY * unit)
    },
    onTouchStart(event: TouchEvent<HTMLDivElement>) {
      const point = event.touches.length === 1 ? event.touches[0] : null
      touch.current = point ? { x: point.clientX, y: point.clientY, identity } : null
    },
    onTouchMove(event: TouchEvent<HTMLDivElement>) {
      const point = event.touches[0], previous = touch.current
      if (!point || event.touches.length !== 1 || previous?.identity !== identity) { touch.current = null; return }
      touch.current = { x: point.clientX, y: point.clientY, identity }
      const delta = previous.y - point.clientY
      if (Math.abs(delta) > Math.abs(previous.x - point.clientX)) move(event.currentTarget, delta)
    }
  }
}

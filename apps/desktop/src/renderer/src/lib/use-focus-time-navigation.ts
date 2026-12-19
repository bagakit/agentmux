import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore } from '../store'
import { focusIntervalWindow } from './focus-time-window'

export function useFocusTimeNavigation(compression: number, setCompression: (value: number) => void) {
  const windowChoice = useAppStore(state => state.focusTimelineWindow)
  const saveWindow = useAppStore(state => state.setFocusTimelineWindow)
  // A single gesture can interleave pan and zoom. Project every input now,
  // then publish its final anchor and duration together, including on teardown.
  const [gesture, setGesture] = useState<typeof windowChoice | null>(null)
  const choice = gesture ?? windowChoice
  const { hours, anchor } = choice
  const pageHours = hours * (3 * compression + 1) / 4
  const pending = useRef<{ choice: typeof windowChoice; timer: ReturnType<typeof setTimeout> } | null>(null)
  const settleWindow = useCallback(() => {
    const last = pending.current
    if (!last) return
    clearTimeout(last.timer)
    pending.current = null
    saveWindow(last.choice)
    setGesture(null)
  }, [saveWindow])
  const stageWindow = useCallback((choice: typeof windowChoice) => {
    if (pending.current) clearTimeout(pending.current.timer)
    pending.current = { choice, timer: setTimeout(settleWindow, 180) }
    setGesture(choice)
  }, [settleWindow])
  useEffect(() => {
    window.addEventListener('pagehide', settleWindow)
    return () => { window.removeEventListener('pagehide', settleWindow); settleWindow() }
  }, [settleWindow])
  const panBy = useCallback((view: typeof windowChoice & { now: number }, movement: number) => {
    const base = pending.current?.choice ?? view
    stageWindow({ hours: base.hours, anchor: (base.anchor ?? view.now) + movement })
  }, [stageWindow])
  const [previous, setPrevious] = useState<{ choice: typeof windowChoice; compression: number } | null>(null)
  const current = () => pending.current?.choice ?? choice
  const setHours = (value: number) => stageWindow({ hours: value, anchor: current().anchor })
  const navigate = (next: typeof windowChoice) => {
    if (pending.current) clearTimeout(pending.current.timer)
    pending.current = null
    setGesture(null)
    saveWindow(next)
  }
  function zoomTo(start: number, through: number) {
    if (!previous) setPrevious({ choice: current(), compression })
    navigate(focusIntervalWindow(start, through, compression))
  }
  function goBack() {
    if (!previous) return
    navigate(previous.choice)
    setCompression(previous.compression)
    setPrevious(null)
  }
  return { hours, anchor, pageHours, setHours, panBy, zoomTo, goBack, canGoBack: !!previous,
    setAnchor: (at: number | null) => navigate({ hours: current().hours, anchor: at }) }
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore } from '../store'
import { focusIntervalWindow, focusTimeWindow, type FocusTimelineWindow } from './focus-time-window'

type View = { choice: FocusTimelineWindow; compression: number }

export function useFocusTimeNavigation(savedCompression: number, saveCompression: (value: number) => void) {
  const windowChoice = useAppStore(state => state.focusTimelineWindow)
  const saveWindow = useAppStore(state => state.setFocusTimelineWindow)
  // A search borrows the current scale and window. All navigation inside it,
  // including interval zoom and its return target, stays off the saved view.
  const [search, setSearch] = useState<(View & { previous: View | null }) | null>(null)
  const compression = search?.compression ?? savedCompression
  const setCompression = (value: number) => search ? setSearch({ ...search, compression: value }) : saveCompression(value)
  // A single gesture can interleave pan and zoom. Project every input now,
  // then publish its final anchor and duration together, including on teardown.
  const [gesture, setGesture] = useState<typeof windowChoice | null>(null)
  const choice = search?.choice ?? gesture ?? windowChoice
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
  const searching = !!search
  const panBy = useCallback((view: typeof windowChoice & { now: number }, movement: number) => {
    if (searching) {
      setSearch(before => before && { ...before, choice: { hours: before.choice.hours, anchor: (before.choice.anchor ?? view.now) + movement } })
      return
    }
    const base = pending.current?.choice ?? view
    stageWindow({ hours: base.hours, anchor: (base.anchor ?? view.now) + movement })
  }, [stageWindow, searching])
  const [savedPrevious, setPrevious] = useState<View | null>(null)
  const previous = search ? search.previous : savedPrevious
  const current = () => search?.choice ?? pending.current?.choice ?? choice
  const setHours = (hours: number) => {
    const next = { hours, anchor: current().anchor }
    if (search) setSearch({ ...search, choice: next })
    else stageWindow(next)
  }
  const navigate = (next: typeof windowChoice) => {
    if (search) { setSearch({ ...search, choice: next }); return }
    if (pending.current) clearTimeout(pending.current.timer)
    pending.current = null
    setGesture(null)
    saveWindow(next)
  }
  function zoomTo(start: number, through: number) {
    const target = focusIntervalWindow(start, through, compression)
    if (search) { setSearch({ choice: target, compression, previous: previous ?? { choice, compression } }); return }
    if (!previous) setPrevious({ choice: current(), compression })
    navigate(target)
  }
  function goBack() {
    if (!previous) return
    if (search) { setSearch({ ...previous, previous: null }); return }
    navigate(previous.choice)
    setCompression(previous.compression)
    setPrevious(null)
  }
  function locateMatch(at: number, now: number) {
    const view = current()
    const range = focusTimeWindow(view.anchor ?? now, view.hours, compression)
    // Keep the surrounding tracks stationary for hits already in the window.
    const anchor = at >= range.start && at <= range.end ? view.anchor ?? now : at
    setSearch({ choice: { hours: view.hours, anchor }, compression, previous: search?.previous ?? null })
  }
  const endSearch = useCallback(() => setSearch(null), [])
  return { hours, anchor, pageHours, setHours, panBy, zoomTo, goBack, canGoBack: !!previous,
    compression, setCompression, locateMatch, endSearch,
    setAnchor: (at: number | null) => navigate({ hours: current().hours, anchor: at }) }
}

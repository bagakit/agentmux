import { semanticIconComponent } from '@agentmux/client-ui/icons'
import {
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import {
  getWorkbenchTabStripState,
  sameWorkbenchTabStripState,
  type WorkbenchTabStripState
} from '../lib/workbench-tab-strip'

const ThemeNavigationPreviousIcon = semanticIconComponent('navigation.previous')
const ThemeNavigationNextIcon = semanticIconComponent('navigation.next')


const EMPTY_SCROLL_STATE: WorkbenchTabStripState = {
  hasOverflow: false,
  canScrollStart: false,
  canScrollEnd: false
}

export function WorkbenchTabStrip({
  activeTabId,
  visible,
  tabIds,
  children,
  trailingAction
}: {
  activeTabId: string | null
  visible: boolean
  tabIds: readonly string[]
  children: ReactNode
  /** A creation action after the original Tabs, within the same scroll/keyboard surface. */
  trailingAction?: ReactNode
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [scrollState, setScrollState] = useState(EMPTY_SCROLL_STATE)
  const tabIdsKey = useMemo(() => tabIds.join('\u0000'), [tabIds])
  const hasTrailingAction = trailingAction != null
  const measured = useRef<WorkbenchTabStripState | null>(null)
  const lastReveal = useRef<{ activeTabId: string; tabIdsKey: string } | null>(null)

  const revealActiveTab = useEffectEvent((element: HTMLElement) => {
    const state = measured.current
    if (!activeTabId || !state || state.hasOverflow !== scrollState.hasOverflow) return
    if (lastReveal.current?.activeTabId === activeTabId && lastReveal.current.tabIdsKey === tabIdsKey) return
    const activeTab = Array.from(
      element.querySelectorAll<HTMLElement>('[data-workbench-tab-id]')
    ).find((candidate) => candidate.dataset.workbenchTabId === activeTabId)
    if (!activeTab) return
    lastReveal.current = { activeTabId, tabIdsKey }
    if (state.hasOverflow) activeTab.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })

  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!visible || !element) return
    let active = true
    const update = (): void => {
      if (!active) return
      const nextState = getWorkbenchTabStripState(element)
      measured.current = nextState
      setScrollState(current => sameWorkbenchTabStripState(current, nextState) ? current : nextState)
    }
    const handleWheel = (event: globalThis.WheelEvent) => {
      if (!active) return
      if (element.scrollWidth <= element.clientWidth) return
      if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
      event.preventDefault()
      element.scrollLeft += event.deltaY
    }
    // The observer's first delivery owns mount and structural changes. Child
    // widths can change overflow while the viewport's own width stays fixed.
    const observer = new ResizeObserver(() => {
      if (!active) return
      update()
      revealActiveTab(element)
    })
    observer.observe(element)
    for (const child of element.children) observer.observe(child)
    element.addEventListener('scroll', update, { passive: true })
    element.addEventListener('wheel', handleWheel, { passive: false })
    return () => {
      active = false
      measured.current = null
      observer.disconnect()
      element.removeEventListener('scroll', update)
      element.removeEventListener('wheel', handleWheel)
    }
  }, [visible, tabIdsKey, hasTrailingAction])

  useLayoutEffect(() => {
    const element = scrollRef.current
    // Overflow arrows also apply scroll padding. Reveal against that geometry
    // only after the corresponding class is in the DOM.
    if (visible && element) revealActiveTab(element)
  }, [visible, activeTabId, scrollState.hasOverflow])

  function scrollByPage(direction: -1 | 1): void {
    const element = scrollRef.current
    if (!visible || !element) return
    element.scrollBy({
      left: direction * Math.max(120, element.clientWidth * 0.72),
      behavior: 'smooth'
    })
  }

  return (
    <div className={`workbench-tab-strip ${scrollState.hasOverflow ? 'workbench-tab-strip--overflow' : ''}`}>
      <div
        ref={scrollRef}
        className="pane-tabbar__tabs"
      >
        {children}
        {trailingAction}
      </div>
      {scrollState.hasOverflow ? (
        <>
          <button
            type="button"
            className="workbench-tab-strip__nav workbench-tab-strip__nav--start"
            title="Scroll tabs left"
            aria-label="Scroll tabs left"
            disabled={!scrollState.canScrollStart}
            onClick={() => scrollByPage(-1)}
          >
            <ThemeNavigationPreviousIcon size={13} />
          </button>
          <button
            type="button"
            className="workbench-tab-strip__nav workbench-tab-strip__nav--end"
            title="Scroll tabs right"
            aria-label="Scroll tabs right"
            disabled={!scrollState.canScrollEnd}
            onClick={() => scrollByPage(1)}
          >
            <ThemeNavigationNextIcon size={13} />
          </button>
        </>
      ) : null}
    </div>
  )
}

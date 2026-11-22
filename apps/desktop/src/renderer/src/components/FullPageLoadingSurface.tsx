import { useEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useClientUiOwnerDocument } from '@agentmux/client-ui/overlay-host'
import { SurfaceState } from './SurfaceState'
import { api } from '../lib/api'
import { resolveBrandHero } from '../lib/brand-hero'

const ThemeStatusWaitingIcon = semanticIconComponent('status.waiting')
const ThemeStatusInfoIcon = semanticIconComponent('status.info')


export type FullPageLoadingPhase = 'loading' | 'recovering' | 'failed' | 'parked'

/** Local waiting time is presentation, never evidence of Agent or Runtime progress. */
function WaitingActivity({ surface, visible }: { surface: RefObject<HTMLElement | null>; visible: boolean }) {
  const [seconds, setSeconds] = useState(0)
  const [shown, setShown] = useState(visible)
  const startedAt = useRef(Date.now()).current
  const activity = useRef<SVGSVGElement>(null)
  const placedDocument = useClientUiOwnerDocument()
  useEffect(() => {
    if (!visible) { setShown(false); return }
    const owner = surface.current?.ownerDocument ?? placedDocument ?? document
    const view = owner.defaultView
    if (!view) return
    // Native intersection is delivered after layout. An early computed-style
    // read would force the just-mounted Workbench through layout synchronously.
    let inView: boolean | null = view.IntersectionObserver ? null : true
    let timer: ReturnType<typeof setInterval> | undefined
    const tick = () => setSeconds(Math.floor((Date.now() - startedAt) / 1000))
    const visiblePlacement = (node: HTMLElement): boolean => {
      const style = view.getComputedStyle(node)
      // CSS parking can pause the waiting icon without changing its intersection.
      const parked = activity.current && view.getComputedStyle(activity.current).animationPlayState === 'paused'
      return style.display !== 'none' && style.visibility !== 'hidden' && !parked
    }
    function syncVisibility() {
      const node = surface.current
      const connected = !owner.hidden && node?.isConnected === true && node.ownerDocument === owner
      if (connected && inView === null) return
      const showing = connected && inView === true && visiblePlacement(node)
      setShown(showing)
      if (showing && timer === undefined) { tick(); timer = setInterval(tick, 1000) }
      else if (!showing && timer !== undefined) { clearInterval(timer); timer = undefined }
    }
    const observer = typeof view.IntersectionObserver === 'undefined' ? undefined : new view.IntersectionObserver(entries => {
      inView = entries.some(entry => entry.isIntersecting)
      syncVisibility()
    })
    const ancestors = new view.MutationObserver(entries => {
      if (entries.some(entry => entry.type === 'childList')) observeAncestors()
      syncVisibility()
    })
    function observeAncestors() {
      ancestors.disconnect()
      // Only the current ancestor chain: no subtree scan or unrelated Session
      // facts. A retained host move rebinds this same presentation consumer.
      for (let node: HTMLElement | null = surface.current; node; node = node.parentElement) {
        ancestors.observe(node, { attributes: true, childList: true,
          attributeFilter: ['class', 'style', 'hidden', 'inert', 'data-active', 'data-workbench-layout-state'] })
      }
    }
    observeAncestors()
    if (surface.current) observer?.observe(surface.current)
    owner.addEventListener('visibilitychange', syncVisibility)
    syncVisibility()
    return () => {
      if (timer !== undefined) clearInterval(timer)
      observer?.disconnect()
      ancestors.disconnect()
      owner.removeEventListener('visibilitychange', syncVisibility)
    }
  }, [surface, visible, startedAt, placedDocument])
  return <span className="full-page-loading__waiting" data-waiting-visible={shown} aria-live="off">
    <ThemeStatusWaitingIcon ref={activity} animation={shown ? 'wait' : 'none'} className="full-page-loading__activity" size={18} aria-hidden="true" />
    <span>{seconds >= 15 ? 'Still waiting' : 'Waiting'}</span>
    <span className="full-page-loading__elapsed" aria-label="Time waiting in this view">{seconds}s</span>
  </span>
}

/**
 * The app launch paints before configuration loads, so its realm comes from the synchronous
 * theme bootstrap Main answered for this window. The art is chosen once per mount and never
 * swapped after first paint; a load failure hides it and leaves the stage readable.
 */
function AppLaunchArt() {
  const [hero] = useState(() => {
    const initial = api.ui.initialTheme
    return initial?.status === 'available' ? resolveBrandHero('launch', initial.appIcon) : resolveBrandHero('launch', undefined, false)
  })
  return <div className="full-page-loading__atmosphere" aria-hidden="true" data-realm={hero.realm} data-art-realm={hero.artRealm}>
    <img className="full-page-loading__art" src={hero.art} alt="" onError={(event) => { event.currentTarget.hidden = true }} />
    <div className="full-page-loading__light" />
    <span className="brand-colophon full-page-loading__colophon">{hero.colophon}</span>
  </div>
}

/**
 * Shared full-surface loading stage. It owns presentation only: lifecycle facts,
 * retry policy and durable layout state stay with the caller.
 */
export function FullPageLoadingSurface({
  phase,
  scope,
  eyebrow = 'AgentMux',
  title,
  description,
  detail,
  actions,
  details,
  supplement,
  children,
  className,
  visible = true
}: {
  phase: FullPageLoadingPhase
  scope: 'app' | 'region'
  eyebrow?: string
  title: string
  description?: ReactNode
  detail: string
  actions?: ReactNode
  details?: { summary: string; content: ReactNode }
  supplement?: ReactNode
  children?: ReactNode
  className?: string
  visible?: boolean
}) {
  const failed = phase === 'failed'
  const busy = phase === 'loading' || phase === 'recovering'
  // Finish the Region's first entrance when a settled phase needs to be seen.
  const [animateEntry, setAnimateEntry] = useState(scope === 'region' && phase === 'loading')
  if (animateEntry && phase !== 'loading') setAnimateEntry(false)
  const surfaceRef = useRef<HTMLElement>(null)
  const frameRef = useRef<number | null>(null)
  useEffect(() => () => { if (frameRef.current !== null) cancelAnimationFrame(frameRef.current) }, [])
  function resetLight() {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
    frameRef.current = null
    for (const name of ['--startup-focus-x', '--startup-focus-y', '--startup-offset-x', '--startup-offset-y']) surfaceRef.current?.style.removeProperty(name)
  }
  function moveLight(event: PointerEvent<HTMLElement>) {
    if (event.pointerType === 'touch' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const { clientX, clientY } = event
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null
      const surface = surfaceRef.current
      if (!surface) return
      const bounds = surface.getBoundingClientRect()
      if (!bounds.width || !bounds.height) return
      const x = Math.max(0, Math.min(1, (clientX - bounds.left) / bounds.width))
      const y = Math.max(0, Math.min(1, (clientY - bounds.top) / bounds.height))
      surface.style.setProperty('--startup-focus-x', `${x * 100}%`)
      surface.style.setProperty('--startup-focus-y', `${y * 100}%`)
      surface.style.setProperty('--startup-offset-x', `${(x - .5) * 8}px`)
      surface.style.setProperty('--startup-offset-y', `${(y - .5) * 6}px`)
    })
  }
  return (
    <section
      ref={surfaceRef}
      className={`full-page-loading full-page-loading--${scope} full-page-loading--${phase}${className ? ` ${className}` : ''}`}
      data-loading-phase={phase}
      data-loading-intro={animateEntry ? '' : undefined}
      data-loading-scope={scope}
      onPointerMove={scope === 'app' ? moveLight : undefined}
      onPointerLeave={scope === 'app' ? resetLight : undefined}
      role={failed ? 'alert' : 'status'}
      aria-label={eyebrow}
      aria-live="polite"
      aria-busy={busy}
    >
      {scope === 'app' ? <AppLaunchArt /> : null}
      {scope === 'app' ? <div className="full-page-loading__brand"><span>AgentMux</span><span>Workspace runtime</span></div> : null}
      <SurfaceState className="full-page-loading__stage"
        activity={busy && children == null ? <WaitingActivity key={phase} surface={surfaceRef} visible={visible} /> : undefined}
        identity={!busy && scope === 'region' && children == null ? <ThemeStatusInfoIcon size={22} aria-hidden="true" /> : undefined}
        title={children == null ? title : undefined}
        description={children == null ? description : undefined}
        actions={actions}
        body={<>{children}{detail ? <p className="full-page-loading__detail">{detail}</p> : null}{supplement}</>}
        details={details} />
    </section>
  )
}

import { createPortal } from 'react-dom'
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom'
import { memo, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { observeTimelineFrame, type TimelineFrame } from '../lib/timeline-film'
import { WindowOverlayPortal } from './WindowOverlayHost'

const ImageIcon = semanticIconComponent('file.image')
const positions = new WeakMap<HTMLElement, number>()

const Still = memo(function Still({ frame, large = false, slot }: { frame: TimelineFrame; large?: boolean; slot?: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => observeTimelineFrame(ref.current!, frame, large), [frame.key, large])
  return <span className="timeline-film-still" data-film-slot={slot}>
    <canvas width={1} height={1} ref={ref} role="img" aria-label={frame.label} />
    <span className="timeline-film-placeholder"><ImageIcon size={large ? 20 : 12} />
      {large && <span>Preview unavailable</span>}
    </span>
  </span>
}, (before, after) => before.slot === after.slot && before.large === after.large && before.frame.key === after.frame.key && before.frame.label === after.frame.label)

function cursorPosition(anchor: HTMLElement, x: number) {
  const box = anchor.getBoundingClientRect()
  return Math.max(0, Math.min(1, (x - box.left) / Math.max(1, box.width)))
}

/** Only the open preview consumes pointer motion. Stepping within a frame
 * leaves the entire time track and the canvas bitmap untouched. */
export function TimelineFilmPreview({ frames, anchor }: { frames: readonly TimelineFrame[]; anchor: HTMLElement }) {
  const [index, setIndex] = useState(() => {
    const x = positions.get(anchor)
    return x === undefined ? 0 : Math.min(frames.length - 1, Math.floor(cursorPosition(anchor, x) * frames.length))
  })
  const selected = Math.min(index, frames.length - 1)
  const active = frames[selected]
  const playhead = useRef<HTMLSpanElement>(null)
  const selection = useRef(selected)
  selection.current = selected
  useLayoutEffect(() => {
    const view = anchor.ownerDocument.defaultView!
    let tick = 0, x = 0
    const indicate = (ratio: number) => {
      if (playhead.current) playhead.current.style.transform = 'translateX(' + (ratio * 100) + '%)'
    }
    const choose = (value: number) => {
      if (selection.current !== value) setIndex(selection.current = value)
    }
    const entry = positions.get(anchor)
    indicate(entry === undefined ? (selection.current + .5) / frames.length : cursorPosition(anchor, entry))
    const move = (event: PointerEvent) => {
      x = event.clientX
      if (tick) return
      tick = view.requestAnimationFrame(() => {
        tick = 0
        const ratio = cursorPosition(anchor, x)
        indicate(ratio)
        choose(Math.min(frames.length - 1, Math.floor(ratio * frames.length)))
      })
    }
    const key = (event: KeyboardEvent) => {
      if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.defaultPrevented) return
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      event.stopPropagation()
      view.cancelAnimationFrame(tick)
      tick = 0
      choose(Math.min(frames.length - 1, Math.max(0, selection.current + (event.key === 'ArrowRight' ? 1 : -1))))
      indicate((selection.current + .5) / frames.length)
    }
    const button = anchor.closest('button') ?? anchor
    button.addEventListener('pointermove', move)
    button.addEventListener('keydown', key)
    return () => {
      view.cancelAnimationFrame(tick)
      button.removeEventListener('pointermove', move)
      button.removeEventListener('keydown', key)
    }
  }, [anchor, frames.length])
  useLayoutEffect(() => {
    const strip = anchor.matches('.timeline-film-strip') ? anchor : anchor.querySelector('.timeline-film-strip')
    const cell = strip?.querySelector(`[data-film-slot="${selected}"]`)
    cell?.setAttribute('data-current', 'true')
    return () => cell?.removeAttribute('data-current')
  }, [anchor, selected, active?.key])
  if (!active) return null
  return <div className="timeline-film-preview" data-frame-index={selected}>
    {frames.length > 1 && createPortal(<span ref={playhead} className="timeline-film-head" aria-hidden="true" />, anchor)}
    <div className="timeline-film-screen"><Still key={active.key} frame={active} large /></div>
    {frames.length > 1 && <div className="timeline-film-meter" aria-hidden="true">
      <span style={{ width: 100 / frames.length + '%', transform: 'translateX(' + (selected * 100) + '%)' }} />
    </div>}
    <div className="timeline-film-caption" aria-live="polite">
      <ImageIcon size={12} /><span dir="auto">{active.label}</span>
      <b>{String(selected + 1).padStart(2, '0')} <span>/</span> {String(frames.length).padStart(2, '0')}</b>
    </div>
    {frames.length > 1 && <div className="timeline-film-contact" aria-hidden="true">
      {frames.map((frame, i) => <span key={frame.key} data-current={i === selected || undefined}><Still frame={frame} /></span>)}
    </div>}
  </div>
}

function FilmPopup({ frames, anchor, children }: { frames: readonly TimelineFrame[]; anchor: HTMLElement; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const id = useId()
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const button = anchor.closest('button') ?? anchor
    const prior = button.getAttribute('aria-describedby')
    button.setAttribute('aria-describedby', [prior, id].filter(Boolean).join(' '))
    let disposed = false
    const stop = autoUpdate(anchor, node, () => {
      void computePosition(anchor, node, { strategy: 'fixed', placement: 'top',
        middleware: [offset(10), flip(), shift({ padding: 8, crossAxis: true })] }).then(({ x, y }) => {
        if (!disposed) Object.assign(node.style, { left: x + 'px', top: y + 'px', visibility: 'visible' })
      })
    })
    return () => {
      stop()
      disposed = true
      if (button.getAttribute('aria-describedby') === [prior, id].filter(Boolean).join(' ')) {
        if (prior) button.setAttribute('aria-describedby', prior)
        else button.removeAttribute('aria-describedby')
      }
    }
  }, [anchor, id])
  return <WindowOverlayPortal layer="tooltip"><div ref={ref} id={id} role="tooltip" className="timeline-film-popup" data-captioned={!!children || undefined}>
    <TimelineFilmPreview frames={frames} anchor={anchor} />
    {children}
  </div></WindowOverlayPortal>
}

/** The existing report/work button remains the only navigation target.
 * Focus embeds the large viewer in its existing inspection surface. */
export function TimelineFilmStrip({ frames, popup = false, popupContent, cover }: {
  frames: readonly TimelineFrame[]; popup?: boolean; popupContent?: ReactNode
  cover?: { source: string; slots: readonly number[] } | undefined
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const strip = ref.current, button = strip?.closest('button')
    if (!button || !strip) return
    const target = popup ? strip : button
    let delay: ReturnType<typeof setTimeout> | undefined
    const remember = (event: PointerEvent) => { positions.set(target, event.clientX) }
    const enter = (event: PointerEvent) => {
      remember(event)
      if (popup) delay = setTimeout(() => setAnchor(strip), 160)
    }
    const focus = () => { if (popup && button.matches(':focus-visible')) setAnchor(strip) }
    const dismiss = () => {
      clearTimeout(delay)
      positions.delete(target)
      if (popup) setAnchor(null)
    }
    button.addEventListener('pointerenter', enter)
    button.addEventListener('pointermove', remember)
    button.addEventListener('pointerleave', dismiss)
    if (popup) {
      button.addEventListener('focus', focus)
      button.addEventListener('blur', dismiss)
      button.addEventListener('click', dismiss)
    }
    return () => {
      clearTimeout(delay)
      positions.delete(target)
      button.removeEventListener('pointerenter', enter)
      button.removeEventListener('pointermove', remember)
      button.removeEventListener('pointerleave', dismiss)
      button.removeEventListener('focus', focus)
      button.removeEventListener('blur', dismiss)
      button.removeEventListener('click', dismiss)
    }
  }, [popup, !!frames.length])
  useLayoutEffect(() => {
    if (!anchor || !popup) return
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setAnchor(null) }
    anchor.ownerDocument.addEventListener('keydown', escape)
    return () => anchor.ownerDocument.removeEventListener('keydown', escape)
  }, [anchor, popup])
  if (!frames.length) return null
  const slots = cover?.slots ?? frames.slice(0, 3).map((_, i) => i)
  return <span ref={ref} className="timeline-film-strip" data-film-source={cover?.source} data-count={slots.length}>
    <span className="timeline-film-reel" aria-hidden="true">
      {slots.map(i => <Still key={frames[i]!.key} frame={frames[i]!} slot={i} />)}
      {frames.length > 1 && <span className="timeline-film-total">{frames.length}</span>}
    </span>
    {popup && anchor && <FilmPopup frames={frames} anchor={anchor}>{popupContent}</FilmPopup>}
  </span>
}

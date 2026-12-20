import { PointerRestGateContext } from '../lib/pointer-rest-gate'
import { holdRevealedCard } from '../lib/focus-preview-transit'
import { FocusMessageContext } from './FocusMessageContext'
import { FocusExcerpt } from './FocusExcerpt'
import { TimelineFilmPreview } from './TimelineFilm'
import { Fragment, useContext, useId, useLayoutEffect, useRef } from 'react'
import { autoUpdate, computePosition, offset, shift, size, type VirtualElement } from '@floating-ui/dom'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { FocusTimelineEventFacts } from '../lib/focus-timeline-event-facts'
import { WindowOverlayPortal } from './WindowOverlayHost'

const ThemeObjectActivityIcon = semanticIconComponent('object.activity')
const ThemeActionRevealIcon = semanticIconComponent('action.reveal')
const ThemeStatusRunningIcon = semanticIconComponent('status.running')
const ThemeStatusUnknownIcon = semanticIconComponent('status.unknown')
const ThemeConversationIcon = semanticIconComponent('object.conversation')


/** Only the existing event's already-read facts; no focus, Reader or resource work. */
export function FocusTimelineEventPreview({ facts, anchor, onClose, onMouseEnter, onMouseLeave }: {
  facts: FocusTimelineEventFacts; anchor: HTMLElement; onClose(): void
  onMouseEnter(): void; onMouseLeave(): void
}) {
  const hasFilm = !!facts.frames?.length
  const pointerGate = useContext(PointerRestGateContext)
  const grouped = facts.nearby?.[0]?.when === 'group'
  const hasLines = !!facts.lines?.length || !!facts.dialogue?.length || !!facts.nearby?.length
  const element = useRef<HTMLDivElement>(null), id = useId()
  useLayoutEffect(() => {
    const surface = element.current, header = anchor.closest('.recent-focus')?.querySelector<HTMLElement>('.recent-focus__header')
    if (!surface || !header) return
    const previous = anchor.getAttribute('aria-describedby')
    anchor.setAttribute('aria-describedby', id)
    let disposed = false
    const reference: VirtualElement = { contextElement: header, getBoundingClientRect() {
      const bounds = anchor.getBoundingClientRect()
      return new DOMRect(bounds.left, header.getBoundingClientRect().top, bounds.width, 0)
    } }
    const update = async () => {
      const position = await computePosition(reference, surface, { strategy: 'fixed', placement: 'top',
        middleware: [offset(6), shift({ padding: 8 }), size({ padding: 8, apply({ availableWidth, availableHeight }) {
          if (!disposed) Object.assign(surface.style, { width: `${Math.max(0, Math.min(hasLines ? 436 : hasFilm ? 380 : 304, availableWidth))}px`,
            maxHeight: `${Math.max(0, Math.min(hasFilm || hasLines ? 590 : 360, window.innerHeight * (hasFilm || hasLines ? .82 : .6), availableHeight))}px` })
        } })] })
      if (!disposed) Object.assign(surface.style, { left: `${position.x}px`, top: `${position.y}px`, visibility: 'visible' })
    }
    const stop = autoUpdate(reference, surface, () => { void update() })
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      holdRevealedCard(surface, pointerGate, id)
      onClose()
    }
    document.addEventListener('keydown', escape)
    return () => {
      disposed = true; stop(); document.removeEventListener('keydown', escape)
      if (anchor.getAttribute('aria-describedby') === id) {
        if (previous) anchor.setAttribute('aria-describedby', previous); else anchor.removeAttribute('aria-describedby')
      }
    }
  }, [anchor, id, onClose, hasFilm, hasLines, pointerGate])
  const Icon = { work: ThemeObjectActivityIcon, focus: ThemeActionRevealIcon, live: ThemeStatusRunningIcon, gap: ThemeStatusUnknownIcon, messages: ThemeConversationIcon }[facts.kind]
  return <WindowOverlayPortal layer="tooltip"><div ref={element} id={id} role="tooltip"
    className="recent-focus__message-preview recent-focus__event-preview" data-event-kind={facts.kind} data-story={hasLines || undefined}
    onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave}>
    <header><Icon size={14} aria-hidden="true" /><strong>{facts.name}</strong></header>
    <div className="recent-focus__event-kind">{facts.event}{facts.duration ? <strong>{facts.duration}</strong> : null}</div>
    {facts.recap && !grouped && <p className="recent-focus__story-recap" dir="auto"><FocusExcerpt text={facts.recap} /></p>}
    {facts.frames?.length ? <TimelineFilmPreview frames={facts.frames} anchor={anchor} /> : null}
    {grouped ? null : facts.dialogue ? <div className="recent-focus__dialogue" role="list" aria-label="Conversation excerpts">
      {facts.dialogue.map((line, index) => <Fragment key={index}>
        {index === 1 && !!facts.omitted && <small>{facts.omitted} more records between excerpts</small>}
        <div className="recent-focus__story-line" role="listitem" data-cue-source={line.source}>
          <div><strong>{'peer' in line ? <>{line.source === 'Sent' ? 'Sent to' : 'Received from'} <bdi>{line.peer}</bdi></> : line.source}</strong><time>{line.at}</time></div>
          <p className="recent-focus__event-excerpt" dir="auto"><FocusExcerpt text={line.text} /></p>
        </div>
      </Fragment>)}
    </div> : facts.lines?.map(line => <div className="recent-focus__story-line" key={line.source} data-cue-source={line.source}>
      <div><strong>{line.count > 1 ? line.source === 'Query' ? `First of ${line.count} queries` : `Latest of ${line.count} replies` : line.source}</strong>
        <time>{line.at}</time>
      </div>
      <p className="recent-focus__event-excerpt" dir="auto"><FocusExcerpt text={line.text} /></p>
    </div>)}
    {!!facts.nearby?.length && <FocusMessageContext lines={facts.nearby} />}
    <p className="recent-focus__event-time">{facts.time}</p>
    <p className="recent-focus__event-project">{facts.project}</p>
    <footer className="recent-focus__event-note">{facts.note}</footer>
  </div></WindowOverlayPortal>
}

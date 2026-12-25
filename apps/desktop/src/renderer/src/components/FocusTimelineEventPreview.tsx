import { PointerRestGateContext } from '../lib/pointer-rest-gate'
import { holdRevealedCard } from '../lib/focus-preview-transit'
import { FocusMessageContext } from './FocusMessageContext'
import { FocusRelations } from './FocusCardRelations'
import { FocusSpeakerAvatar } from './FocusSpeakerAvatar'
import { FocusExcerpt } from './FocusExcerpt'
import { TimelineFilmPreview } from './TimelineFilm'
import { Fragment, useContext, useId, useLayoutEffect, useRef, useState } from 'react'
import { defaultRangeExtractor, observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import { autoUpdate, computePosition, offset, shift, size, type VirtualElement } from '@floating-ui/dom'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { ConversationRecord } from '@agentmux/client-ui/conversation-records'
import type { FocusDescribeSpeaker } from '../lib/conversation-sender-details'
import { sameFocusTrack } from '../lib/focus-message-context'
import { focusReaderExcerpt, focusRecordTitle } from '../lib/focus-record-summary'
import type { FocusTimeFormatters } from '../lib/focus-timeline-ruler'
import type { FocusTimelineEventFacts } from '../lib/focus-timeline-event-facts'
import { WindowOverlayPortal } from './WindowOverlayHost'

const ThemeObjectActivityIcon = semanticIconComponent('object.activity')
const ThemeActionRevealIcon = semanticIconComponent('action.reveal')
const ThemeStatusRunningIcon = semanticIconComponent('status.running')
const ThemeStatusUnknownIcon = semanticIconComponent('status.unknown')
const ThemeConversationIcon = semanticIconComponent('object.conversation')

type Group = {
  records: readonly ConversationRecord[]
  primary: number
  move: number
  describe: FocusDescribeSpeaker
  time: FocusTimeFormatters
  read(record: ConversationRecord): void
}
export type FocusEventPreview = FocusTimelineEventFacts & { group?: Group }

/** Keep the marker as the only tab stop. Arrow keys enter the list without
 * opening a reader. Retain the active option when scrolling past it. */
function GroupRecords({ group, anchor, id }: { group: Group; anchor: HTMLElement; id: string }) {
  const { records, primary, move, describe, time, read } = group
  const notices = useContext(FocusRelations)?.notices
  const viewport = useRef<HTMLDivElement>(null)
  const [index, setIndex] = useState((primary + move + records.length) % records.length)
  const list = useVirtualizer({
    count: records.length, getScrollElement: () => viewport.current, estimateSize: () => 36, overscan: 1, useFlushSync: false,
    observeElementRect: (instance, emit) => observeElementRect(instance, rect => emit({ ...rect, height: rect.height || 288 })),
    rangeExtractor: range => {
      const rows = defaultRangeExtractor(range)
      if (index < rows[0]!) rows.unshift(index)
      if (index > rows.at(-1)!) rows.push(index)
      return rows
    }
  })
  useLayoutEffect(() => {
    const panel = viewport.current!
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return
      const inside = event.currentTarget === panel
      if (inside && event.key === 'Tab') { anchor.focus({ preventScroll: true }); return }
      if (event.shiftKey) return
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        setIndex((index + (event.key === 'ArrowUp' ? -1 : 1) + records.length) % records.length)
        panel.focus({ preventScroll: true })
      } else if (inside && (event.key === 'Enter' || event.key === ' ')) read(records[index]!)
      else return
      event.preventDefault()
      event.stopPropagation()
    }
    panel.addEventListener('keydown', key)
    anchor.addEventListener('keydown', key)
    return () => {
      panel.removeEventListener('keydown', key)
      anchor.removeEventListener('keydown', key)
    }
  }, [anchor, index, records, read])
  useLayoutEffect(() => { list.scrollToIndex(index, { align: 'auto' }) }, [index, list])
  return <div className="recent-focus__group-records" ref={viewport} id={id} tabIndex={-1}
    role="listbox" aria-label="Conversation excerpts" aria-activedescendant={`${id}-${index}`}>
    <div style={{ position: 'relative', height: list.getTotalSize() }}>
      {list.getVirtualItems().map(row => {
        const record = records[row.index]!
        const speaker = record.speaker!
        const identity = describe(speaker)
        const title = focusRecordTitle(record, identity.name, notices)
        const excerpt = sameFocusTrack(records[0]!, record) && focusReaderExcerpt(record, notices)
        return <button type="button" role="option" tabIndex={-1} key={record.id} id={`${id}-${row.index}`}
          data-nearby-record="group" aria-posinset={row.index + 1} aria-setsize={records.length} aria-selected={row.index === index}
          style={{ top: row.start, height: row.size }} onMouseDown={event => event.preventDefault()} onClick={() => read(record)}>
          <span aria-hidden="true"><FocusSpeakerAvatar speaker={speaker} identity={{ ...identity, name: title }} size={18} /></span>
          <strong>{title}</strong>
          <span dir="auto">{excerpt ? <FocusExcerpt text={excerpt} /> : 'View original'}</span>
          <time title={time.detailed(record.recordedAt!)}>{time.clock(record.recordedAt!)}</time>
        </button>
      })}
    </div>
  </div>
}

/** Only the existing event's facts. Inspection never opens the reader. */
export function FocusTimelineEventPreview({ facts, anchor, onClose, onMouseEnter, onMouseLeave }: {
  facts: FocusEventPreview; anchor: HTMLElement; onClose(): void
  onMouseEnter(): void; onMouseLeave(): void
}) {
  const hasFilm = !!facts.frames?.length
  const pointerGate = useContext(PointerRestGateContext)
  const grouped = !!facts.group
  const hasLines = grouped || !!facts.lines?.length || !!facts.dialogue?.length || !!facts.nearby?.length
  const element = useRef<HTMLDivElement>(null), id = useId()
  useLayoutEffect(() => {
    const surface = element.current, header = anchor.closest('.recent-focus')?.querySelector<HTMLElement>('.recent-focus__header')
    if (!surface || !header) return
    const relation = grouped ? 'aria-controls' : 'aria-describedby'
    const previous = anchor.getAttribute(relation)
    anchor.setAttribute(relation, id)
    if (grouped) anchor.setAttribute('aria-expanded', 'true')
    let disposed = false, enterList = !!facts.group?.move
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
      if (disposed) return
      Object.assign(surface.style, { left: `${position.x}px`, top: `${position.y}px`, visibility: 'visible' })
      // A hidden floating surface cannot receive focus. Transfer it only on
      // initial keyboard entry, and only if the trigger still holds it.
      if (enterList && document.activeElement === anchor) document.getElementById(id)?.focus({ preventScroll: true })
      enterList = false
    }
    const stop = autoUpdate(reference, surface, () => { void update() })
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      holdRevealedCard(surface, pointerGate, id)
      if (grouped && surface.contains(document.activeElement)) anchor.focus({ preventScroll: true })
      onClose()
    }
    document.addEventListener('keydown', escape)
    return () => {
      disposed = true; stop(); document.removeEventListener('keydown', escape)
      if (anchor.getAttribute(relation) === id) {
        if (previous) anchor.setAttribute(relation, previous); else anchor.removeAttribute(relation)
        if (grouped) anchor.removeAttribute('aria-expanded')
      }
    }
  }, [anchor, id, onClose, hasFilm, hasLines, pointerGate, grouped, facts.group?.move])
  const Icon = { work: ThemeObjectActivityIcon, focus: ThemeActionRevealIcon, live: ThemeStatusRunningIcon, gap: ThemeStatusUnknownIcon, messages: ThemeConversationIcon }[facts.kind]
  return <WindowOverlayPortal layer={grouped ? 'popover' : 'tooltip'}><div ref={element} id={grouped ? undefined : id} role={grouped ? undefined : 'tooltip'}
    className="recent-focus__message-preview recent-focus__event-preview" data-event-kind={facts.kind} data-story={hasLines || undefined}
    data-group={grouped || undefined}
    onFocus={onMouseEnter} onMouseEnter={onMouseEnter} onMouseLeave={event => { if (!event.currentTarget.contains(document.activeElement)) onMouseLeave() }}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== anchor) onMouseLeave() }}>
    <header title={grouped ? facts.project : undefined}><Icon size={14} aria-hidden="true" /><strong>{facts.name}</strong>{grouped && <span>{facts.event}</span>}</header>
    {!grouped && <div className="recent-focus__event-kind">{facts.event}{facts.duration ? <strong>{facts.duration}</strong> : null}</div>}
    {facts.recap && !grouped && <p className="recent-focus__story-recap" dir="auto"><FocusExcerpt text={facts.recap} /></p>}
    {facts.frames?.length ? <TimelineFilmPreview frames={facts.frames} anchor={anchor} /> : null}
    {facts.group ? <GroupRecords group={facts.group} id={id} anchor={anchor} /> : facts.dialogue ? <div className="recent-focus__dialogue" role="list" aria-label="Conversation excerpts">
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
    {!grouped && <>
      <p className="recent-focus__event-time">{facts.time}</p>
      <p className="recent-focus__event-project">{facts.project}</p>
    </>}
    <footer className="recent-focus__event-note">{facts.note}</footer>
  </div></WindowOverlayPortal>
}

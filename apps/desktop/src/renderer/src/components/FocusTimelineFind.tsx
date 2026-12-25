import { createContext, useContext, useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import type { QuestionTrail, TimedRecord } from '../lib/focus-question-trail'
import type { ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { FocusDescribeSpeaker } from '../lib/conversation-sender-details'
import { EMPTY_FOCUS_MESSAGES, type PreviewOrigin } from '../lib/focus-timeline-records'
import type { FocusTimeFormatters } from '../lib/focus-timeline-ruler'
import { focusReaderExcerpt, focusRecordTitle } from '../lib/focus-record-summary'
import { FocusRelations } from './FocusCardRelations'
import { FocusExcerpt } from './FocusExcerpt'
import '../styles/focus-timeline-find.css'

const Search = semanticIconComponent('action.search')
const Previous = semanticIconComponent('navigation.previous')
const Next = semanticIconComponent('navigation.next')
const Locate = semanticIconComponent('action.locate')
const Close = semanticIconComponent('action.close')
const Records = semanticIconComponent('object.conversation')

export type LocateRecords = (records: readonly TimedRecord[], selectedId: string | undefined, trigger: HTMLElement, trail?: QuestionTrail['kind']) => void

export function ShowOnTimeline({ results, selectedId, onLocate, now }: {
  now: number
  results: readonly ConversationRecord[]; selectedId: string | undefined; onLocate: LocateRecords
}) {
  const timed = useMemo(() => {
    const through = Date.now()
    return results.filter((record): record is TimedRecord =>
      record.recordedAt !== undefined && Number.isFinite(record.recordedAt) && record.recordedAt <= through)
  }, [results, now])
  return <button className="focus-find-start" type="button" disabled={!timed.length}
    aria-label="Show on timeline" title="Only loaded matches with a recorded time up to now can be located."
    onClick={event => onLocate(timed, selectedId, event.currentTarget)}>
    <Locate size={13} />{timed.length ? 'Show on timeline' : 'No matches with a time up to now'}
    {timed.length > 0 && timed.length < results.length && <span>{timed.length} of {results.length}</span>}
  </button>
}

type Match = {
  current: ConversationRecord | undefined
  matches: ReadonlySet<ConversationRecord>
  origin: PreviewOrigin | undefined
  read(record: ConversationRecord): void
}
export const FocusTimelineMatchContext = createContext<Match | null>(null)

type FindState = {
  trail: QuestionTrail['kind'] | undefined
  anchor: HTMLElement | undefined; scope: string | undefined; source: string | undefined
  hits: readonly { id: string; at: number; revision: NonNullable<ConversationRecord['event']>['revision'] | undefined }[]
  index: number; scrollTop: number; trigger: HTMLElement
}

type Viewport = RefObject<HTMLDivElement | null>

/** The original reader keeps the bodies, selection and query. Keep only the
 * ordered addresses for stepping, and resolve against this exact source. */
export function useFocusTimelineFind({ anchor, origin, source, trail, messages, viewport, now, locateMatch, endSearch, read }: {
  anchor: HTMLElement | undefined; origin: PreviewOrigin | undefined; source: string | undefined
  trail: QuestionTrail | undefined
  messages: readonly ConversationRecord[]; viewport: Viewport; now: number
  locateMatch(at: number, now: number): void; endSearch(): void; read(record: ConversationRecord): void
}) {
  const [state, setState] = useState<FindState | null>(null)
  const restore = useRef<{ scrollTop: number; trigger?: HTMLElement } | null>(null)
  const valid = state && state.anchor === anchor && state.scope === origin?.scope && state.source === source
  const found = valid ? state : null
  const page = found?.trail ? trail?.kind === found.trail ? trail.records : EMPTY_FOCUS_MESSAGES : messages
  const hits = found?.hits
  const resolved = useMemo(() => {
    if (!hits) return
    const byId = new Map(page.map(record => [record.id, record]))
    const records = hits.map(hit => {
      const record = byId.get(hit.id)
      return record && record.recordedAt === hit.at && record.event?.revision === hit.revision ? record : undefined
    })
    return { records, matches: new Set(records.filter(record => record !== undefined)) }
  }, [hits, page])
  const begin: LocateRecords = (records, selectedId, trigger, trail) => {
    const index = Math.max(0, records.findIndex(record => record.id === selectedId))
    if (!records[index]) return
    const hits = records.map(record => ({ id: record.id, at: record.recordedAt, revision: record.event?.revision }))
    setState({ anchor, trail, scope: origin?.scope, source, hits, index, scrollTop: viewport.current?.scrollTop ?? 0, trigger })
    locateMatch(records[index].recordedAt, now)
  }
  const exit = useCallback((record?: ConversationRecord) => {
    if (!found) return
    restore.current = found
    setState(null)
    endSearch()
    if (record) read(record)
  }, [found, endSearch, read])
  useLayoutEffect(() => {
    if (state && !valid) {
      restore.current = { scrollTop: state.scrollTop }
      setState(null)
      endSearch()
    } else if (!state && restore.current) {
      const { scrollTop, trigger } = restore.current
      restore.current = null
      trigger?.focus({ preventScroll: true })
      const port = viewport.current
      if (!port) return
      port.scrollTop = scrollTop
      // Layout effects may still be publishing visible rows for the original
      // projects. Retry only a clamped write and never override a later scroll.
      const clamped = port.scrollTop
      if (clamped === scrollTop) return
      const frame = requestAnimationFrame(() => {
        if (port.scrollTop === clamped && viewport.current === port) port.scrollTop = scrollTop
      })
      return () => cancelAnimationFrame(frame)
    }
  }, [state, valid, endSearch, viewport])
  const show = (index: number) => {
    const hit = found?.hits[index]
    if (!found || !hit) return
    if (found.index !== index) setState({ ...found, index })
    locateMatch(hit.at, now)
  }
  const match = useMemo<Match | null>(() => found && resolved ? {
    current: resolved.records[found.index], matches: resolved.matches, origin, read: exit
  } : null, [found, resolved, origin, exit])
  return { match, begin, found, show, exit }
}

export function FocusTimelineFind({ found, match, show, exit, time, describe, viewport, visible }: {
  found: FindState; match: Match; show(index: number): void; exit(record?: ConversationRecord): void
  time: FocusTimeFormatters; describe: FocusDescribeSpeaker; viewport: Viewport; visible: boolean
}) {
  const { index, hits } = found
  const { current } = match
  const bar = useRef<HTMLDivElement>(null)
  const [missingRow, setMissingRow] = useState(false)
  useLayoutEffect(() => { bar.current?.focus({ preventScroll: true }) }, [index])
  const reveal = () => {
    const port = viewport.current
    const row = port?.querySelector<HTMLElement>('[data-timeline-match="current"]')?.closest<HTMLElement>('.recent-focus__track')
    setMissingRow(!row || !!row.closest('[hidden], [inert]'))
    if (!port || !row || row.closest('[hidden], [inert]')) return
    const bounds = port.getBoundingClientRect(), target = row.getBoundingClientRect()
    const top = port.querySelector('.recent-focus__ruler')?.getBoundingClientRect().bottom ?? bounds.top
    if (target.top < top) port.scrollTop += target.top - top
    else if (target.bottom > bounds.bottom) port.scrollTop += target.bottom - bounds.bottom
  }
  useLayoutEffect(() => {
    if (!visible) return
    // Newly visible historical projects publish their row count after mount.
    const frame = requestAnimationFrame(reveal)
    return () => cancelAnimationFrame(frame)
  }, [visible, index, viewport, current])
  const notices = useContext(FocusRelations)?.notices
  const excerpt = useMemo(() => current && focusReaderExcerpt(current, notices), [current, notices])
  const speaker = current?.speaker && focusRecordTitle(current, describe(current.speaker).name, notices)
  const at = hits[index]!.at
  const label = found.trail === 'turn' ? 'Same turn' : found.trail === 'segment' ? 'Same segment' : undefined
  return <div className="focus-find" ref={bar} role="group" aria-label={label ? "Question trail" : "Timeline search"} tabIndex={-1}
    onKeyDown={event => {
      if (!visible || event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return
      if (event.key === 'Escape') exit()
      else if (event.key === 'ArrowLeft') show(index - 1)
      else if (event.key === 'ArrowRight') show(index + 1)
      else return
      event.preventDefault()
      event.stopPropagation()
    }}>
    {!label && <Search size={13} aria-hidden="true" />}
    <IconButton type="button" aria-label={label ? "Previous step" : "Previous timeline match"} title={label ? "Previous step (←)" : "Previous match (←)"} disabled={!index} onClick={() => show(index - 1)}><Previous size={14} /></IconButton>
    <span className="focus-find__count" role="status" aria-label={label ? "Question steps" : "Timed matches"}>
      {label && <span className="focus-find__trail" title={label}><span>Same </span>{found.trail}</span>}
      {index + 1} / {hits.length}
    </span>
    <IconButton type="button" aria-label={label ? "Next step" : "Next timeline match"} title={label ? "Next step (→)" : "Next match (→)"} disabled={index + 1 === hits.length} onClick={() => show(index + 1)}><Next size={14} /></IconButton>
    <div className="focus-find__result" aria-live="polite" aria-atomic="true">
      {current ? <>
        {speaker && <strong title={speaker}>{speaker}</strong>}
        <span dir="auto">{missingRow ? 'Track not in view · Open the record' : excerpt ? <FocusExcerpt text={excerpt} /> : 'View original in records'}</span>
      </> : <span>Match no longer in loaded records</span>}
      <time title={time.detailed(at)}><span>{time.shortDate(at)} </span>{time.clock(at)}</time>
    </div>
    <IconButton type="button" aria-label={label ? "Locate step" : "Locate timeline match"} title={label ? "Locate step" : "Locate match"} disabled={!current} onClick={() => { show(index); requestAnimationFrame(reveal) }}><Locate size={14} /></IconButton>
    <IconButton type="button" aria-label={label ? "Read step in conversation records" : "Read matching record"} title={label ? "Read this step in conversation records" : "Read this match in conversation records"} disabled={!current} onClick={() => exit(current)}><Records size={14} /></IconButton>
    <IconButton type="button" aria-label={label ? "Exit question trail" : "Exit timeline search"} title={label ? "Return to question (Esc)" : "Return to conversation records (Esc)"} onClick={() => exit()}><Close size={14} /></IconButton>
  </div>
}

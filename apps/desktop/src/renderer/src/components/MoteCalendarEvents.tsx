import type { AutomationHookReceipt, AutomationHookResultMap } from '@agentmux/core'
import { isMoteHeartbeatSchedule, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { DateTime } from 'luxon'
import { Button } from '@agentmux/client-ui/components/Button'
import { ScheduleResultPanel } from './ScheduleResultPanel'
import { Notice } from '@agentmux/client-ui/components/Notice'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { validateScheduleRpcResult, type ScheduleResultMap } from '@agentmux/core/schedule-rpc'
import type { ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import type { ScheduleOccurrence, ScheduleOccurrenceWindow } from '@agentmux/core/schedule-calendar'
import { calendarPlanStatus, deliveryLabel, editableCalendarOccurrence, needsAttention, turnLabel } from '../lib/mote-calendar-range'
import { hookLabels } from '../lib/mote-automation'
import { useCalendarHooks } from '../lib/mote-calendar-hooks'
import { api } from '../lib/api'
import type { CalendarSchedule } from '../lib/mote-calendar-range'
import { MotePublishedAssignment, scheduleCalendarLabel, scheduleStateLabel } from './ScheduleArrangementRow'

type Page = ScheduleResultMap['schedule.history']
type Receipt = Page['entries'][number]
type Publication = NonNullable<Page['publications']>[number]
type Reading = { entries: Receipt[]; publications: Publication[]; next: string | null; retry?: { cursor: string | undefined } }
type CalendarEvent = { at: number } & (
  | { hook: AutomationHookReceipt }
  | { saved: CalendarSchedule } & ({ receipt: Receipt } | { planned: ScheduleOccurrence } | { publication: Publication })
)
type Disclosure = { key: string; inFocus: boolean; open: boolean }

const receiptKey = (receipt: Receipt) => JSON.stringify([receipt.runId, receipt.operationId])
const slotKey = (id: string, at: number) => JSON.stringify([id, at])
const formatCount = new Intl.NumberFormat()
const CalendarTime = semanticIconComponent('object.schedule')
const Heartbeat = semanticIconComponent('object.heartbeat')
const Warning = semanticIconComponent('status.warning')
const Completed = semanticIconComponent('status.completed')
const History = semanticIconComponent('object.history')
const Forward = semanticIconComponent('navigation.forward')
const Down = semanticIconComponent('navigation.down')

function compareEvents(a: CalendarEvent, b: CalendarEvent) {
  if (a.at !== b.at) return a.at - b.at
  if ('hook' in a) return 'hook' in b ? a.hook.id - b.hook.id : 1
  if ('hook' in b) return -1
  return a.saved.record.loopId.localeCompare(b.saved.record.loopId)
}

function eventHeadline(label: string) {
  const firstClause = label.split(/[，。！？；]|[.!?;](?=\s|$)/u, 1)[0]?.trim() || label
  const preview = firstClause.match(/^.{1,72}/u)?.[0]
  return preview && preview.length < firstClause.length ? preview.trimEnd() + '…' : firstClause
}

const hookStatus = {
  pending: 'Matched · Pending', accepted: 'Input accepted', unknown: 'Outcome unknown',
  cancelled: 'Cancelled', completed: 'Completed', failed: 'Failed'
}

function eventDetails(event: CalendarEvent, heartbeatSourceId: string, now: number) {
  if ('hook' in event) {
    const { execution } = event.hook
    const state = execution?.status
    const status = state ? hookStatus[state] + (execution && execution.count > 1 ? ' · ' + formatCount.format(execution.count) + ' merged' : '')
      : 'Hook · Through #' + event.hook.through
    return { at: event.at, hook: event.hook, key: 'hook:' + event.hook.id,
      label: execution ? hookLabels[execution.event] : 'Context ready', status,
      attention: state === 'unknown' || state === 'failed', upcoming: false, heartbeat: false }
  }
  const { at, saved: { record } } = event
  const receipt = 'receipt' in event ? event.receipt : undefined
  const planned = 'planned' in event ? event.planned : undefined
  const state = planned?.kind === 'next-due' ? scheduleStateLabel(record, now) : undefined
  const result = receipt?.nativeResult.state
  const nativeStatus = result && turnLabel(result)
  const publication = 'publication' in event ? event.publication : record.moteWork?.kind !== 'internal' && record.lastMotePublication?.occurrenceAt === at ? record.lastMotePublication : undefined
  const status = publication ? 'Assignment published' : receipt ? nativeStatus ?? deliveryLabel(receipt.delivery)
    : planned ? calendarPlanStatus(planned, state, planned.repeat && planned.repeat.count > 1
      ? formatCount.format(planned.repeat.count) + ' planned' : 'Planned') : 'Planned'
  const heartbeat = isMoteHeartbeatSchedule(record, heartbeatSourceId)
  const title = !heartbeat && receipt && !receipt.recap ? 'Scheduled input'
    : scheduleCalendarLabel(receipt?.recap ? { ...record, prompt: receipt.recap.text } : record, heartbeat)
  const label = heartbeat || record.subscription ? title : eventHeadline(title)
  return { at, record, receipt, planned, result, nativeStatus, status, heartbeat, label, publication,
    key: JSON.stringify([record.loopId, at, publication?.operationId ?? (receipt ? receiptKey(receipt) : 'plan')]),
    attention: receipt ? needsAttention({ nativeState: receipt.nativeResult.state, delivery: receipt.delivery })
      : state === 'Delivery unconfirmed',
    upcoming: at >= now && (planned?.kind === 'projected' || state === 'Active') }
}

type EventDetails = ReturnType<typeof eventDetails>

function HookMatches({ target, receiptId }: { target: MotePreferencesTarget; receiptId: number }) {
  const [request, setRequest] = useState<{ after?: number }>()
  const [page, setPage] = useState<AutomationHookResultMap['automation.hits']>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!request) return
    let current = true
    setFailed(false)
    setPage(undefined)
    void api.automation.call('automation.hits', { target, receiptId, limit: 3, ...request }).then(
      value => {
        if (!current) return
        if (value.receiptId === receiptId) setPage(value)
        else setFailed(true)
      },
      () => { if (current) setFailed(true) }
    )
    return () => { current = false }
  }, [request])
  return <>
    <button type="button" className="mote-calendar__reader-action" aria-expanded={!!request}
      onClick={() => { setPage(undefined); setRequest(request ? undefined : {}) }}>
      {request ? 'Hide matches' : 'Show matches'}
    </button>
    {request && (failed ? <>
      <p className="mote-calendar__period-empty" role="status">Couldn’t check matching messages.</p>
      <button type="button" className="mote-calendar__reader-action" onClick={() => setRequest({ ...request })}>Retry matches</button>
    </> : !page ? <p className="mote-calendar__period-empty" role="status">Checking matches…</p> : <>
      {!page.items.length && <p className="mote-calendar__period-empty">No matches available.</p>}
      {page.items.map(item => <p key={item.sequence} className="mote-calendar__original-input">
        <small>#{item.sequence}</small>{' '}
        <bdi>{item.issue || (item.state === 'unavailable' ? 'Unavailable' :
          item.preview ? item.preview + (item.truncated ? '…' : '') : 'No text preview')}</bdi>
      </p>)}
      {page.next !== null && <button type="button" className="mote-calendar__reader-action"
        onClick={() => setRequest({ after: page.next! })}>Next matches</button>}
      {request.after !== undefined && <button type="button" className="mote-calendar__reader-action"
        onClick={() => setRequest({})}>First matches</button>}
    </>)}
  </>
}

function EventTime({ at, timezone }: { at: number; timezone: string }) {
  const time = DateTime.fromMillis(at, { zone: timezone })
  return <time dateTime={time.toISO()!} title={time.toFormat('HH:mm:ss ZZ')}>{time.toFormat('HH:mm')}</time>
}

function HeartbeatEventGroup({ first, last, count, timezone, children }: {
  first: EventDetails; last: EventDetails; count: number; timezone: string; children: ReactNode
}) {
  const [expanded, setExpanded] = useState(false)
  return <li className="mote-calendar__event-group">
    <button type="button" className="mote-calendar__event" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <span className="mote-calendar__event-range"><EventTime at={first.at} timezone={timezone} /><EventTime at={last.at} timezone={timezone} /></span>
      <Heartbeat size={14} aria-hidden />
      <span className="mote-calendar__event-copy"><strong>{first.label}</strong><small>{first.status} · {formatCount.format(count)} events</small></span>
      <Down className="mote-calendar__event-arrow" size={12} aria-hidden />
    </button>
    <ol className="mote-calendar__reveal" aria-label={first.label} hidden={!expanded} inert={!expanded}>{children}</ol>
  </li>
}

export function MoteCalendarEvents({ heartbeatSourceId, hookTarget, hookRefresh, schedulesObserved, window, schedules, items, timezone, now, active, focusOccurrence, editing, onOpenRule, onOpenDiscussion, onOpenHookThread, onEditOccurrence }: {
  heartbeatSourceId: string
  hookTarget: MotePreferencesTarget | null
  hookRefresh: number
  schedulesObserved: boolean
  window: ScheduleOccurrenceWindow
  schedules: ReadonlyMap<string, CalendarSchedule>
  items: readonly ScheduleOccurrence[]
  timezone: string
  now: number
  active: boolean
  focusOccurrence?: { scheduleId: string | undefined; at: number } | undefined
  editing?: { scheduleId: string; originalAt: number } | undefined
  onOpenHookThread(agentSessionId: string): void
  onOpenRule(scheduleId: string): void
  onEditOccurrence(scheduleId: string, originalAt: number, invoker: HTMLElement): void
  onOpenDiscussion(record: ContinuousProgressLoop, occurrence: Pick<Receipt, 'agentSessionId'>): void
}) {
  const { from, to } = window
  const hooks = useCalendarHooks(hookTarget, window, active, now, hookRefresh)
  // Only a new schedule operation in this period refreshes schedule receipts.
  const watch = JSON.stringify(!active || from > now ? [] : [...schedules.values()].map(({ record }) => {
    const input = record.lastInputRef
    const occurrence = input?.futureIntent.occurrenceAt ?? record.lastOccurrenceAt ?? -1
    return [record.loopId, occurrence >= from && occurrence < to ? [occurrence, input?.inputKey, record.lastOutcome] : null]
  }).sort(([a], [b]) => String(a).localeCompare(String(b))))
  const [pages, setPages] = useState<ReadonlyMap<string, Reading>>(new Map())
  const current = useRef(pages)
  const [request, setRequest] = useState<{ action: 'more' | 'retry' }>()
  const [busy, setBusy] = useState(false)
  const [disclosure, setDisclosure] = useState<Disclosure>()
  const previous = useRef(new Map<string, string>())
  const consumed = useRef<typeof request>(undefined)

  useEffect(() => {
    if (!active) { setBusy(false); previous.current.clear(); return }
    const action = consumed.current !== request ? request?.action : undefined
    consumed.current = request
    const rows = JSON.parse(watch) as [string, unknown][]
    const ids = new Set(rows.map(([id]) => id))
    for (const id of previous.current.keys()) if (!ids.has(id)) previous.current.delete(id)
    const reads = rows.flatMap(([id, marker]) => {
      const page = current.current.get(id), version = JSON.stringify(marker)
      if (action === 'more' && page?.next && !page.retry) return [{ id, version, cursor: page.next }]
      if (action === 'retry' && page?.retry) return [{ id, version, cursor: page.retry.cursor }]
      return previous.current.get(id) !== version ? [{ id, version, cursor: undefined }] : []
    })
    if (!reads.length) { setBusy(false); return }
    let valid = true
    setBusy(true)
    let next = 0
    async function worker() {
      while (valid && next < reads.length) {
        const { id, version, cursor } = reads[next++]!
        const params = { scheduleId: id, from, to, limit: 12, ...(cursor ? { cursor } : {}) }
        let page: ReturnType<typeof validateScheduleRpcResult<'schedule.history'>> | null
        try { page = validateScheduleRpcResult('schedule.history', await api.schedule.history(params), params) }
        catch { page = null }
        if (!valid) return
        const merged = new Map(current.current)
        const prior = merged.get(id)
        const entries = new Map(prior?.entries.map(receipt => [receiptKey(receipt), receipt]))
        for (const receipt of page?.entries ?? []) {
          const key = receiptKey(receipt), known = entries.get(key)
          entries.set(key, known ? { ...receipt, occurrenceAt: known.occurrenceAt, recap: known.recap ?? receipt.recap } : receipt)
        }
        const failed = !page || page.coverage === 'unconfirmed'
        const publications = new Map(prior?.publications.map(publication => [publication.operationId, publication]))
        for (const publication of page?.publications ?? []) publications.set(publication.operationId, publication)
        merged.set(id, { entries: [...entries.values()], publications: [...publications.values()], next: page?.nextCursor ?? (failed ? prior?.next ?? null : null),
          ...(failed ? { retry: { cursor } } : {}) })
        previous.current.set(id, version)
        current.current = merged
        setPages(merged)
      }
    }
    void Promise.all(Array.from({ length: Math.min(4, reads.length) }, worker)).then(() => {
      if (!valid) return
      setBusy(false)
    })
    return () => { valid = false }
  }, [active, from, to, request, watch])

  const { events, failed, more } = useMemo(() => {
    const timeline: CalendarEvent[] = []
    const recorded = new Set<string>()
    let failed = false, more = false
    for (const [id, saved] of schedules) {
      const page = pages.get(id)
      if (!page) continue
      if (page.retry) failed = true
      else if (page.next) more = true
      for (const receipt of page.entries) {
        recorded.add(slotKey(id, receipt.occurrenceAt))
        timeline.push({ at: receipt.occurrenceAt, saved, receipt })
      }
      for (const publication of page.publications) {
        recorded.add(slotKey(id, publication.occurrenceAt))
        timeline.push({ at: publication.occurrenceAt, saved, publication })
      }
    }
    for (const planned of items) {
      const saved = schedules.get(planned.scheduleId)
      if (saved && !recorded.has(slotKey(planned.scheduleId, planned.at))) timeline.push({ at: planned.at, saved, planned })
    }
    for (const hook of hooks.events) timeline.push({ at: hook.at, hook })
    return { events: timeline.sort(compareEvents), failed, more }
  }, [items, pages, schedules, hooks.events])
  const { groups, focus, focusLabel } = useMemo(() => {
    const rows = events.map(event => eventDetails(event, heartbeatSourceId, now))
    const groups: EventDetails[][] = []
    let attention: EventDetails | undefined, upcoming: EventDetails | undefined, recent: EventDetails | undefined
    for (const row of rows) {
      if (row.attention) attention = row
      if (row.upcoming) upcoming ??= row
      if (row.hook || row.receipt || row.publication || row.planned?.kind === 'last-accepted') recent = row
      const group = groups.at(-1), previous = group?.[0]
      if (row.heartbeat && row.receipt && !row.attention && previous?.receipt && !previous.attention &&
        previous.record.loopId === row.record.loopId && previous.result === row.result && previous.receipt.delivery === row.receipt.delivery) {
        group!.push(row)
      } else groups.push([row])
    }
    if (focusOccurrence) {
      if (focusOccurrence.scheduleId === undefined) {
        const newest = rows.filter(row => row.hook).reverse()
        const selected = newest.find(row => row.at === focusOccurrence.at)
        return { groups, focus: selected ?? newest[0], focusLabel: selected ? 'Selected event' : 'Latest hook' }
      }
      const related = rows.filter(row => row.record?.loopId === focusOccurrence.scheduleId)
      const event = related.find(row => row.at === focusOccurrence.at)
      return { groups, focus: event ?? related[0], focusLabel: event ? 'Selected event' : 'Selected schedule' }
    }
    return { groups, focus: attention ?? upcoming ?? recent, focusLabel: attention ? 'Needs attention' : upcoming ? 'Next up' : 'Latest event' }
  }, [events, heartbeatSourceId, now, focusOccurrence])

  function isExpanded(event: EventDetails, inFocus: boolean) {
    return disclosure?.key === event.key && disclosure.inFocus === inFocus && disclosure.open
  }
  function openEvent(event: EventDetails, inFocus: boolean, invoker: HTMLElement) {
    if (event.hook || event.receipt || event.publication) {
      setDisclosure({ key: event.key, inFocus, open: !isExpanded(event, inFocus) })
      return
    }
    const originalAt = editableCalendarOccurrence(event.planned, event.record, now)
    if (originalAt !== undefined) onEditOccurrence(event.record.loopId, originalAt, invoker)
    else onOpenRule(event.record.loopId)
  }
  function recap(event: EventDetails, inFocus: boolean) {
    if (disclosure?.key !== event.key || disclosure.inFocus !== inFocus) return null
    if (event.hook) {
      const { execution, subscriptionId, scheduleId, submissionId } = event.hook
      const session = execution?.agentSessionId
      const destination = execution?.destination
      return <div className="mote-calendar__recap mote-calendar__reveal" hidden={!disclosure.open} inert={!disclosure.open}>
        {execution && <div className="mote-calendar__recap-heading">
          <strong>{event.status}</strong>
          <small>{execution.count === 1 ? '1 match' : formatCount.format(execution.count) + ' matches'} · Rule v{execution.revision}</small>
          {execution.issue && <p className="mote-calendar__original-input">{execution.issue}</p>}
        </div>}
        {active && disclosure.open && execution && hookTarget &&
          <HookMatches key={JSON.stringify([hookTarget, event.hook.id, hookRefresh])} target={hookTarget} receiptId={event.hook.id} />}
        {session && <button type="button" className="mote-calendar__reader-action" onClick={() => onOpenHookThread(session)}>
          {execution.threadId ? 'Open original Thread' : 'Open original discussion'}<Forward size={12} aria-hidden />
        </button>}
        <p className="mote-calendar__original-input"><strong>Subscription</strong> {subscriptionId}<br />
          <strong>{execution ? 'Rule' : 'Schedule'}</strong> {scheduleId}<br />
          <strong>Submission</strong> {submissionId}
          {destination?.kind === 'mote' && <><br /><strong>Destination</strong> Mote main conversation</>}
          {destination?.kind === 'agent' && <><br /><strong>Agent</strong> {destination.agentId}</>}
          {(execution?.threadId || destination?.kind === 'thread') && <><br /><strong>Thread</strong> {destination?.kind === 'thread' ? destination.threadId : execution?.threadId}</>}
          {session && <><br /><strong>Session</strong> {session}</>}</p>
      </div>
    }
    const { receipt, nativeStatus, record, publication } = event
    if (publication) return <div className="mote-calendar__recap mote-calendar__reveal" hidden={!disclosure.open} inert={!disclosure.open}>
      <MotePublishedAssignment schedule={record} publication={publication} />
    </div>
    if (!receipt) return null
    return <div className="mote-calendar__recap mote-calendar__reveal" hidden={!disclosure.open} inert={!disclosure.open}>
      {record.subscription ? <ScheduleResultPanel open={disclosure.open} timezone={timezone}
        agent={receipt.agentSessionId ?? schedules.get(record.loopId)?.discussion ?? record.agentSessionId} reference={{ scheduleId: record.loopId,
        occurrenceAt: receipt.occurrenceAt, inputOperationId: receipt.operationId }} /> : null}
      <div className="mote-calendar__recap-heading">
        <strong>Original input</strong><small>{deliveryLabel(receipt.delivery)}{nativeStatus ? ' · ' + nativeStatus : ''}</small>
      </div>
      <p className="mote-calendar__original-input">{receipt.recap ? receipt.recap.text + (receipt.recap.truncated ? '…' : '') : 'Original input text is unavailable.'}</p>
      <button type="button" className="mote-calendar__reader-action" onClick={() => onOpenDiscussion(record, receipt)}>
        {receipt.threadId ? 'Open original Thread' : 'Open original discussion'}<Forward size={12} aria-hidden />
      </button>
    </div>
  }
  function eventRow(event: EventDetails) {
    const Icon = event.attention ? Warning : event.heartbeat ? Heartbeat : event.result === 'completed' ? Completed : event.upcoming ? CalendarTime : History
    return <li key={event.key} data-event-result={event.result} data-event-kind={event.hook ? 'hook' : event.receipt || event.publication ? 'recorded' : event.planned?.kind}>
      <button type="button" className="mote-calendar__event" data-event-schedule={event.record?.loopId} data-attention={event.attention || undefined}
        data-event-occurrence={event.at}
        aria-expanded={event.hook || event.receipt || event.publication ? isExpanded(event, false) : undefined} onClick={click => openEvent(event, false, click.currentTarget)}>
        <EventTime at={event.at} timezone={timezone} />
        <Icon size={14} aria-hidden />
        <span className="mote-calendar__event-copy"><strong>{event.label}</strong><small>{event.status}</small></span>
        {event.hook || event.receipt || event.publication ? <Down className="mote-calendar__event-arrow" size={12} aria-hidden /> : <Forward className="mote-calendar__event-arrow" size={12} aria-hidden />}
      </button>
      {recap(event, false)}
    </li>
  }
  const focusOriginalAt = focus?.record && editableCalendarOccurrence(focus.planned, focus.record, now)
  const focusEditable = focusOriginalAt !== undefined
  const editedFocus = !!focus?.record && editing?.scheduleId === focus.record.loopId && editing.originalAt === focusOriginalAt
  const FocusIcon = focus?.attention ? Warning : focus?.upcoming ? CalendarTime : History

  return <div className="mote-calendar__events" aria-busy={busy || hooks.busy}>
    {focus ? <div className="mote-calendar__focus" hidden={editedFocus} inert={editedFocus}>
      <button type="button" className="mote-calendar__highlight" data-focus-event={focus.key} data-attention={focus.attention || undefined}
        aria-expanded={focus.hook || focus.receipt || focus.publication ? isExpanded(focus, true) : undefined} onClick={click => openEvent(focus, true, click.currentTarget)}>
        <span className="mote-calendar__highlight-heading"><FocusIcon size={15} aria-hidden /><span>{focusLabel}</span><EventTime at={focus.at} timezone={timezone} /></span>
        <strong>{focus.label}</strong>
        <small>{focus.status}</small>
        {focusEditable ? <span className="mote-calendar__edit-once">Edit once <Forward size={14} aria-hidden /></span>
          : focus.hook || focus.receipt || focus.publication ? <Down className="mote-calendar__event-arrow" size={14} aria-hidden /> : <Forward className="mote-calendar__event-arrow" size={14} aria-hidden />}
      </button>
      {recap(focus, true)}
    </div> : null}
    {failed ? <Notice tone="unknown" density="compact" messageRole="status"
      actions={<Button disabled={!active} onClick={() => setRequest({ action: 'retry' })}>Retry</Button>}>
      Some events could not be checked.
    </Notice> : null}
    {!schedulesObserved ? <p className="mote-calendar__period-empty">Arrangements are unconfirmed.</p> : null}
    {hooks.failed ? <Notice tone="unknown" density="compact" messageRole="status"
      actions={<Button disabled={!active || hooks.busy} onClick={hooks.retry}>Retry hooks</Button>}>
      Hook history unavailable.
    </Notice> : null}
    {groups.length || more ? <section className="mote-calendar__timeline">
      <header className="mote-calendar__timeline-heading">
        <h5>Events</h5>
        {hooks.next !== null && !hooks.failed ? <button type="button" className="mote-calendar__reader-action" disabled={!active || hooks.busy} onClick={hooks.more}>Earlier hooks</button> : null}
        {more ? <button type="button" className="mote-calendar__reader-action" disabled={!active} onClick={() => setRequest({ action: 'more' })}>Earlier events</button> : null}
      </header>
      <ol aria-label="Calendar events">{groups.map(group => {
        const first = group[0]!
        if (group.length === 1) return eventRow(first)
        return <HeartbeatEventGroup key={first.key} first={first} last={group.at(-1)!} count={group.length} timezone={timezone}>
          {group.map(eventRow)}
        </HeartbeatEventGroup>
      })}</ol>
    </section> : schedulesObserved && !busy && !failed && !hooks.busy && !hooks.failed ? <p className="mote-calendar__period-empty">No events in this period.</p> : null}
    {busy || hooks.busy ? <p className="mote-calendar__period-empty" role="status">Checking events…</p> : null}
  </div>
}

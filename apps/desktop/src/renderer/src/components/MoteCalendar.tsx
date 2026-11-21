import { isMoteHeartbeatSchedule, motePresenceSourceId } from '@agentmux/core/mote-preferences'
import { Button } from '@agentmux/client-ui/components/Button'
import { requestDesktopFocusWorkfaceReveal } from '../lib/desktop-presentation'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { DateTime } from 'luxon'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { ContinuousProgressLoop, ScheduleCreator } from '@agentmux/core/continuous-progress-scheduler'
import { projectScheduleOccurrences, sliceScheduleOccurrences } from '@agentmux/core/schedule-calendar'
import { automationCalendarTimezone, resolveAutomationPreferences } from '../../../shared/automation-preferences'
import type { SessionSnapshot } from '../../../shared/contracts'
import type { MoteWorkfaceScope } from '../lib/mote-workface'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { locateScheduleDiscussion, matchesScheduleDiscussion } from '../lib/mote-schedule-discussion'
import { agentSessionPresentationIndex } from '../lib/session-presentation'
import { useScheduleClock } from '../lib/schedule-clock'
import { useScheduleRecords, type ScheduleQuery } from '../lib/schedule-controller'
import { useAppStore } from '../store'
import { useSpaceContentPresentation } from '../lib/space-content-presentation'
import { useCalendarReceipts } from '../lib/mote-calendar-receipts'
import { calendarCellLines, calendarDayWindow, calendarHourWindows, calendarReceiptLines, calendarScheduleGroups, type CalendarCellLine } from '../lib/mote-calendar-range'
import { SurfaceModeSwitch } from './SurfaceModeSwitch'
import { ScheduleArrangementRow, scheduleCalendarLabel, scheduleRuleLabel, scheduleStateLabel } from './ScheduleArrangementRow'
import { ScheduleCreateForm, type CalendarCreateSelection } from './ScheduleCreateForm'
import '../styles/mote-calendar-filter.css'
import { MoteCalendarTimes } from './MoteCalendarTimes'
import { MoteCalendarEvents } from './MoteCalendarEvents'
import { ScheduleSubscriptionDialog } from './ScheduleSubscriptionDialog'
import { ScheduleThumbnail } from './ScheduleThumbnail'
import { topicSpaceIconTarget } from '../lib/space-object-appearance'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { MoteQuickModeDialog } from './MoteQuickMode'
import { useMoteHeartbeatReading } from '../lib/mote-heartbeat-reading'
import { moteHeartbeatReadingPresentation } from '../lib/mote-heartbeat-presentation'
import { moteConnectionTarget } from '../lib/mote-connection-default'
import { scheduleCreatorKey } from '../lib/schedule-sources'

const Search = semanticIconComponent('action.search')
const ChevronLeft = semanticIconComponent('navigation.back')
const ChevronRight = semanticIconComponent('navigation.forward')
const Plus = semanticIconComponent('action.create')
const Heartbeat = semanticIconComponent('object.heartbeat')
const CalendarSources = semanticIconComponent('object.schedule')
const Person = semanticIconComponent('object.agent')
const automaticCare = { source: 'official', reference: { scheduleId: 'mote-heartbeat' } } as const
const Close = semanticIconComponent('action.close')
type CalendarMode = 'day' | 'three-days' | 'week' | 'month' | 'upcoming'
const hourLabel = (hour: number) => String(hour).padStart(2, '0') + ':00'
const hoursOfDay = Array.from({ length: 24 }, (_, hour) => hour)
const formatCount = new Intl.NumberFormat()

function toggleSource(previous: ReadonlySet<string>, key: string, show: boolean) {
  const next = new Set(previous)
  if (show) next.delete(key)
  else next.add(key)
  return next
}

/** Exact directory facts only. A logical path or scratch container never grants scope. */
export function moteScheduleQueries(scope: MoteWorkfaceScope): ScheduleQuery[] {
  if (scope.issue || scope.topic.readError) return []
  const paths = scope.topic.confirmedDirectoryPaths ?? (scope.topic.physicalDirectoryPath ? [scope.topic.physicalDirectoryPath] : [])
  return [...new Set(paths)].sort().map(workspacePath => ({ scope: { hostId: scope.workspace.hostId, workspacePath } }))
}
export function MoteCalendar({ scope, reference, active, openRequest, onSelectDiscussion }: {
  scope: MoteWorkfaceScope; reference?: WorkbenchProjectionSelection | null | undefined; active: boolean
  onSelectDiscussion?: (reference: WorkbenchProjectionSelection) => boolean
  openRequest?: { scheduleId: string } | undefined
}) {
  const heartbeatSourceId = useMemo(() => motePresenceSourceId({ hostId: scope.workspace.hostId, moteId: scope.topic.id }), [scope.workspace.hostId, scope.topic.id])
  const contentPresentation = useSpaceContentPresentation()
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const legacyQueries = moteScheduleQueries(scope)
  const mote = { target: scope.issue || scope.topic.readError ? null : moteConnectionTarget(scope, bindings),
    title: scope.topic.title, path: scope.topic.physicalDirectoryPath }
  const queries: ScheduleQuery[] = mote.target ? [...legacyQueries, { mote: mote.target }] : legacyQueries
  const retained = useRef(queries)
  if (queries.length) retained.current = queries
  const source = useScheduleRecords(queries.length ? queries : retained.current, active && queries.length > 0)
  const [timezone] = useState(() => automationCalendarTimezone(resolveAutomationPreferences(useAppStore.getState().config?.automation)))
  const [mode, setMode] = useState<CalendarMode>('month')
  const now = useScheduleClock(active, mode === 'upcoming' ? 1000 : 60000)
  const [selected, setSelected] = useState(() => DateTime.now().setZone(timezone).toISODate()!)
  const [period, setPeriod] = useState(selected)
  const [selectedHour, setSelectedHour] = useState(() => DateTime.fromMillis(now, { zone: timezone }).hour)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const detailsInvoker = useRef<HTMLElement | null>(null)
  const periodReader = useRef<HTMLElement>(null)
  const periodTitle = useRef<HTMLHeadingElement>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<ContinuousProgressLoop['status'] | 'all'>('all')
  const [hideHeartbeat, setHideHeartbeat] = useState(false)
  const [subscriptionsOpen, setSubscriptionsOpen] = useState(false)
  const [catalogScope, setCatalogScope] = useState<string>()
  const avatarTarget = topicSpaceIconTarget(scope.workspace, scope.topic, bindings)
  const avatarIcon = useAppStore(state => avatarTarget ? state.spaceObjectIcons[avatarTarget.key] ?? null : null)
  const avatar = <SpaceObjectIcon kind="mote" name={scope.topic.title} manualIcon={avatarIcon}
    avatarWorkspaceId={avatarTarget?.avatarTarget?.workspaceId} avatarTopicId={avatarTarget?.avatarTarget?.topicId}
    avatarObjectKey={avatarTarget?.avatarTarget?.objectKey} visible={false} />
  const [hiddenSubscriptions, setHiddenSubscriptions] = useState<ReadonlySet<string>>(() => new Set())
  const [hiddenPersonalCalendars, setHiddenPersonalCalendars] = useState<ReadonlySet<string>>(() => new Set())
  const subscribeTrigger = useRef<HTMLButtonElement>(null)
  const scheduleScopeKey = JSON.stringify([scope.workspace.hostId, scope.workspace.id, scope.workspace.path, scope.topic.id])
  const catalogOpen = active && catalogScope === scheduleScopeKey
  const sourcesOpen = active && subscriptionsOpen
  const care = useMoteHeartbeatReading(scope, Boolean(mote.target) && (catalogOpen || sourcesOpen))
  const carePresentation = moteHeartbeatReadingPresentation(care.saved, care.unavailable)
  const currentHeartbeat = care.saved?.maintenance?.schedule
  const careSource = {
    label: care.loading && !care.saved ? 'Checking care…' : carePresentation.label,
    detail: carePresentation.detail,
    ...(currentHeartbeat && !care.unavailable && carePresentation.state !== 'unknown' ? { schedule: currentHeartbeat } : {})
  }
  const mainConversation = care.saved?.defaults.conversation
  const careControl = useRef<HTMLButtonElement>(null)
  const [careScope, setCareScope] = useState<string>()
  const searchTrigger = useRef<HTMLButtonElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const normalizedSearch = search.trim().toLocaleLowerCase()
  const filtering = Boolean(normalizedSearch || hideHeartbeat || hiddenSubscriptions.size || hiddenPersonalCalendars.size || statusFilter !== 'all')
  function clearSearchFilters() { setSearch(''); setStatusFilter('all') }
  function showAllSources() {
    clearSearchFilters()
    setHideHeartbeat(false)
    setHiddenSubscriptions(new Set())
    setHiddenPersonalCalendars(new Set())
  }
  useEffect(() => { if (searchOpen) searchInput.current?.focus() }, [searchOpen])
  const [showEnded, setShowEnded] = useState(false), [navigationIssue, setNavigationIssue] = useState<string>()
  const [createRequest, setCreateRequest] = useState<CalendarCreateSelection>()
  const createTrigger = useRef<HTMLButtonElement>(null)
  const surface = useRef<HTMLDivElement>(null), grid = useRef<HTMLDivElement>(null), focusFrame = useRef<number | undefined>(undefined)
  const weekScroll = useRef<HTMLDivElement>(null), weekViewport = useRef<{ period: number; top: number } | undefined>(undefined)
  const visible = useRef(active); visible.current = active
  useEffect(() => () => { if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current) }, [])
  const labels = useAppStore(useMemo(() => {
    let sessions: readonly SessionSnapshot[] | undefined
    let labels: (string | undefined)[] = []
    return (state: ReturnType<typeof useAppStore.getState>) => {
      if (!active || sessions === state.sessions || source.records.length === 0) return labels
      sessions = state.sessions
      const index = agentSessionPresentationIndex(state.sessions)
      const next = source.records.map(record => {
        if (record.moteWork?.kind === 'internal') return undefined
        const candidates = index.get(record.agentSessionId)?.filter(session => matchesScheduleDiscussion(session, record)) ?? []
        return candidates.length === 1 ? candidates[0]!.label : undefined
      })
      if (next.length !== labels.length || next.some((label, i) => label !== labels[i])) labels = next
      return labels
    }
  }, [active, source.records]))
  const subscriptions = useMemo(() => source.records.flatMap((record, index) => record.subscription && record.status !== 'stopped'
    ? [{ record, title: record.subscription.definition.title, discussion: record.moteWork?.kind === 'internal'
      ? record.moteWork.thread === 'reuse' ? 'Dedicated Thread' : 'New Thread each time' : labels[index] ?? record.agentSessionId }] : []), [source.records, labels])
  const personalCalendars = useMemo(() => {
    const authors = new Map<string, ScheduleCreator>()
    const add = (creator: ScheduleCreator) => authors.set(scheduleCreatorKey(creator), creator)
    if (!sourcesOpen) return authors
    if (mainConversation) add({ hostId: mainConversation.hostId, agentSessionId: mainConversation.sessionId })
    for (const record of source.records) if (record.createdByAgent) add(record.createdByAgent)
    return authors
  }, [sourcesOpen, mainConversation, source.records])
  const personalLabels = useAppStore(useMemo(() => {
    let labels: ReadonlyMap<string, string> = new Map()
    let sessions: readonly SessionSnapshot[] | undefined
    return (state: ReturnType<typeof useAppStore.getState>) => {
      if (!personalCalendars.size || sessions === state.sessions) return labels
      sessions = state.sessions
      const index = agentSessionPresentationIndex(sessions)
      const next = new Map<string, string>()
      for (const [key, author] of personalCalendars) {
        const matches = index.get(author.agentSessionId)?.filter(session =>
          session.hostId === author.hostId && session.control.agentSessionId === author.agentSessionId) ?? []
        if (matches.length === 1) next.set(key, matches[0]!.label)
      }
      if (next.size !== labels.size || [...next].some(([key, label]) => labels.get(key) !== label)) labels = next
      return labels
    }
  }, [personalCalendars]))
  function openCatalog() { setCatalogScope(scheduleScopeKey) }
  function manageCare(control: HTMLButtonElement) { careControl.current = control; setCareScope(scheduleScopeKey) }
  function showCalendarSource(record: ContinuousProgressLoop) {
    if (hideHeartbeat && isMoteHeartbeatSchedule(record, heartbeatSourceId)) setHideHeartbeat(false)
    if (hiddenSubscriptions.has(record.loopId)) setHiddenSubscriptions(previous => toggleSource(previous, record.loopId, true))
    const creator = record.createdByAgent
    if (creator) {
      const key = scheduleCreatorKey(creator)
      if (hiddenPersonalCalendars.has(key)) setHiddenPersonalCalendars(previous => toggleSource(previous, key, true))
    }
  }
  function openDiscussion(record: ContinuousProgressLoop, occurrenceSessionId?: string) {
    const state = useAppStore.getState()
    const original = locateScheduleDiscussion(state, record, reference, occurrenceSessionId)
    if (!original.location || !(onSelectDiscussion ? onSelectDiscussion(original.location) : state.selectMainRegion(original.location, state.workbenchSpaceSelection))) {
      setNavigationIssue(original.issue ?? 'The original discussion could not be focused. Its arrangement is kept.'); return
    }
    setNavigationIssue(undefined)
    if (onSelectDiscussion) return
    const choice = useAppStore.getState().workbenchSpaceSelection
    if (choice) requestDesktopFocusWorkfaceReveal(choice)
    state.setMainSurface('workbench'); contentPresentation?.collapse()
  }
  const byId = useMemo(() => {
    const rows = new Map<string, { record: ContinuousProgressLoop; discussion: string | undefined }>()
    source.records.forEach((record, index) => {
      const discussion = record.moteWork?.kind === 'internal'
        ? record.moteWork.thread === 'reuse' ? 'Dedicated Thread' : 'New Thread each time'
        : labels[index]
      if (statusFilter !== 'all' && record.status !== statusFilter) return
      const heartbeat = isMoteHeartbeatSchedule(record, heartbeatSourceId)
      if (hideHeartbeat && heartbeat) return
      if (record.subscription && hiddenSubscriptions.has(record.loopId)) return
      if (hiddenPersonalCalendars.size && record.createdByAgent && hiddenPersonalCalendars.has(scheduleCreatorKey(record.createdByAgent))) return
      if (normalizedSearch && ![record.subscription?.definition.title, record.prompt, discussion, heartbeat ? 'Heartbeat 心跳' : '']
        .some(text => text?.toLocaleLowerCase().includes(normalizedSearch))) return
      rows.set(record.loopId, { record, discussion })
    })
    return rows
  }, [source.records, labels, hideHeartbeat, heartbeatSourceId, hiddenSubscriptions, hiddenPersonalCalendars, normalizedSearch, statusFilter])
  const visibleRecords = useMemo(() => Array.from(byId.values(), item => item.record), [byId])
  const records = useMemo(() => visibleRecords.filter(record => record.status !== 'stopped'), [visibleRecords])
  const ended = visibleRecords.length - records.length
  const emptyFilter = filtering && source.observed && source.records.length > 0 && !visibleRecords.length
  const periodDate = DateTime.fromISO(period, { zone: timezone })
  const start = periodDate.startOf('month')
  const selectedDate = DateTime.fromISO(selected, { zone: timezone })
  const timed = mode !== 'month' && mode !== 'upcoming'
  const gridStart = mode === 'week' ? periodDate.startOf('week') : timed ? periodDate : start.minus({ days: start.weekday - 1 })
  const cellCount = mode === 'week' ? 7 : mode === 'three-days' ? 3 : mode === 'day' ? 1 : Math.ceil((start.weekday - 1 + start.daysInMonth!) / 7) * 7
  const windowFrom = gridStart.startOf('day').toMillis(), windowTo = gridStart.plus({ days: cellCount }).startOf('day').toMillis()
  const minute = Math.floor(now / 60000) * 60000
  const occurrences = useMemo(() => active && mode !== 'upcoming'
    ? projectScheduleOccurrences(visibleRecords, { from: windowFrom, to: windowTo }, minute)
      .filter(item => item.kind === 'last-accepted' || byId.get(item.scheduleId)?.record.status !== 'stopped') : [],
  [active, mode, visibleRecords, byId, windowFrom, windowTo, minute])
  const visibleDates = useMemo(() => Array.from({ length: cellCount }, (_, index) => DateTime.fromMillis(windowFrom, { zone: timezone }).plus({ days: index }).startOf('day')), [windowFrom, cellCount, timezone])
  const days = useMemo(() => {
    return new Map(visibleDates.map(date => {
      const items = sliceScheduleOccurrences(occurrences, calendarDayWindow(date))
      return [date.toISODate()!, calendarScheduleGroups(items, byId, minute)]
    }))
  }, [visibleDates, occurrences, byId, minute])
  const hourWindows = useMemo(() => new Map(timed ? visibleDates.flatMap(date => [...calendarHourWindows(date)].map(([hour, window]) =>
    [date.toISODate()! + ':' + hour, window] as const)) : []), [timed, visibleDates])
  const hourly = useMemo(() => new Map(active ? [...hourWindows].map(([key, window]) => {
    const items = sliceScheduleOccurrences(occurrences, window)
    return [key, { items, window, groups: calendarScheduleGroups(items, byId, minute) }]
  }) : []), [active, hourWindows, occurrences, byId, minute])
  const bucketStarts = useMemo(() => timed ? Array.from(hourWindows.values(), window => window.from) : visibleDates.map(date => date.toMillis()), [timed, hourWindows, visibleDates])
  const history = useCalendarReceipts(visibleRecords, bucketStarts, windowTo, JSON.stringify(retained.current), active && mode !== 'upcoming' && queries.length > 0 && source.observed && windowFrom <= now)
  const receiptLines = useMemo(() => calendarReceiptLines(history.rows, byId), [history.rows, byId])
  function openPeriod(invoker: HTMLElement) {
    detailsInvoker.current = invoker
    setDetailsOpen(true)
  }
  function closePeriod() {
    setDetailsOpen(false)
    if (detailsInvoker.current?.isConnected) detailsInvoker.current.focus({ preventScroll: true })
  }
  function lineTitle(line: CalendarCellLine) {
    const heartbeat = isMoteHeartbeatSchedule(line.record, heartbeatSourceId)
    if (!line.recorded || heartbeat || line.record.moteWork && line.record.moteWork.kind !== 'internal') return scheduleCalendarLabel(line.record, heartbeat)
    return line.originalLabel ? scheduleCalendarLabel({ ...line.record, prompt: line.originalLabel }) : 'Scheduled input'
  }
  const localTime = useMemo(() => new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit' }), [timezone])
  function lineText(line: CalendarCellLine) {
    if (line.planned && line.planned > 1) return formatCount.format(line.planned) + ' planned'
    const time = localTime.format(line.at)
    if (line.record.moteWork && line.record.moteWork.kind !== 'internal' && line.recorded && line.recorded > 1) return formatCount.format(line.recorded) + ' published'
    if (line.recorded && line.recorded > 1) return line.text + ' ×' + formatCount.format(line.recorded)
    return time + ' · ' + line.text
  }
  function lineContent(line: CalendarCellLine) {
    const heartbeat = isMoteHeartbeatSchedule(line.record, heartbeatSourceId)
    const count = line.recorded ?? line.planned ?? 0
    return <>
      {heartbeat ? <Heartbeat size={13} aria-hidden /> : <span>{lineTitle(line)}</span>}
      <small>{lineText(line)}</small>
      <b aria-hidden="true">{line.attention ? '!' : line.recorded ? '✓' : ''}{count > 1 || (heartbeat && line.planned) ? '×' + formatCount.format(count) : ''}</b>
    </>
  }
  function describeLine(line: CalendarCellLine) {
    const label = lineTitle(line) + ' · ' + lineText(line)
    return line.lastAt && line.lastAt !== line.at ? label + ' (' + localTime.format(line.at) + '–' + localTime.format(line.lastAt) + ')' : label
  }
  function chooseDate(date: DateTime, focus = false, changePeriod = false) {
    const key = date.toISODate()!
    setSelected(key)
    if (changePeriod || mode !== 'three-days' || date.toMillis() < windowFrom || date.toMillis() >= windowTo) setPeriod(key)
    if (focus) {
      if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current)
      focusFrame.current = requestAnimationFrame(() => { if (visible.current) grid.current?.querySelector<HTMLButtonElement>('[data-mote-date="' + key + '"]')?.focus() })
    }
  }
  function changeMode(value: CalendarMode) {
    setDetailsOpen(false); setPeriod(selected); setMode(value)
  }
  function movePeriod(direction: 1 | -1) {
    chooseDate(mode === 'month' ? start.plus({ months: direction }) : gridStart.plus({ days: direction * cellCount }), false, true)
  }
  function prepare(anchor: HTMLElement, date = selectedDate, time = timed ? hourLabel(selectedHour) : undefined) {
    chooseDate(date)
    setCreateRequest(previous => ({ sequence: (previous?.sequence ?? 0) + 1, date: date.toISODate()!, timezone, anchor, ...(time ? { time } : {}) }))
  }
  function dateKey(event: KeyboardEvent<HTMLButtonElement>, date: DateTime) {
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key]
    const next = delta !== undefined ? date.plus({ days: delta }) : event.key === 'Home' ? date.minus({ days: date.weekday - 1 })
      : event.key === 'End' ? date.plus({ days: 7 - date.weekday }) : event.key === 'PageUp' ? date.minus({ months: 1 }) : event.key === 'PageDown' ? date.plus({ months: 1 }) : null
    if (next) { event.preventDefault(); chooseDate(next, true) }
  }
  const row = (record: ContinuousProgressLoop) => <ScheduleArrangementRow
    key={record.loopId} schedule={record} calendarSummary heartbeat={isMoteHeartbeatSchedule(record, heartbeatSourceId)} timezone={timezone} now={now}
    onReceipt={source.accept} discussion={byId.get(record.loopId)?.discussion || 'Original discussion unconfirmed'} onOpenDiscussion={openDiscussion} />
  const requested = useRef<typeof openRequest>(undefined)
  const pendingReveal = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (!active || !openRequest || requested.current === openRequest) return
    requested.current = openRequest
    pendingReveal.current = openRequest.scheduleId
    setMode('upcoming'); setShowEnded(true); clearSearchFilters()
    // Any later input owns attention, even if the original read is still pending.
    const cancel = () => { pendingReveal.current = undefined }
    document.addEventListener('pointerdown', cancel, true)
    document.addEventListener('keydown', cancel, true)
    document.addEventListener('input', cancel, true)
    return () => { cancel(); document.removeEventListener('pointerdown', cancel, true); document.removeEventListener('keydown', cancel, true); document.removeEventListener('input', cancel, true) }
  }, [active, openRequest])
  useLayoutEffect(() => {
    const id = pendingReveal.current
    // A retained snapshot may predate the home row. Keep the original request
    // until this reader confirms it; read failures retain the same retry path.
    if (!active || mode !== 'upcoming' || !showEnded || !id) return
    if (!byId.has(id)) {
      const original = source.records.find(record => record.loopId === id)
      if (original) showCalendarSource(original)
      return
    }
    pendingReveal.current = undefined
    setNavigationIssue(undefined)
    focusArrangement(surface.current, id)
  }, [active, mode, showEnded, source.records, byId, openRequest])
  const today = DateTime.fromMillis(now, { zone: timezone }).toISODate()!
  const hourKeyOfSelection = selected + ':' + selectedHour
  const selectedSlot = hourly.get(hourKeyOfSelection)
  const eventWindow = timed ? hourWindows.get(hourKeyOfSelection) : calendarDayWindow(selectedDate)
  useLayoutEffect(() => {
    if (periodReader.current) periodReader.current.scrollTop = 0
  }, [eventWindow?.from, eventWindow?.to])
  useLayoutEffect(() => {
    if (detailsOpen) periodTitle.current?.focus({ preventScroll: true })
  }, [detailsOpen])
  const selectedGroups = timed ? selectedSlot?.groups ?? [] : days.get(selected) ?? []
  const selectedCount = selectedGroups.reduce((sum, group) => sum + group.planned, 0)
  const selectedEvents = useMemo(() => eventWindow ? sliceScheduleOccurrences(occurrences, eventWindow) : [],
    [occurrences, eventWindow?.from, eventWindow?.to])
  const selectedPlans = useMemo(() => selectedEvents.filter(item => item.kind !== 'last-accepted'), [selectedEvents])
  const ordered = [...(showEnded || statusFilter === 'stopped' ? visibleRecords : records)].sort((a, b) => a.nextCheckAt - b.nextCheckAt || a.loopId.localeCompare(b.loopId))
  const previousRange = useRef(windowFrom)
  useLayoutEffect(() => {
    const direction = Math.sign(windowFrom - previousRange.current)
    previousRange.current = windowFrom
    const board = grid.current
    if (!active || !board || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const animation = board.animate?.([{ opacity: .62, transform: `translateX(${direction * 12}px)` }, { opacity: 1, transform: 'translateX(0)' }],
      { duration: 190, easing: 'cubic-bezier(.2,.72,.18,1)' })
    // A new range or a hidden surface cancels this presentation-only transition.
    void animation?.finished.catch(() => {})
    return () => animation?.cancel()
  }, [active, mode, windowFrom])
  useLayoutEffect(() => {
    if (!active || !timed || !source.observed || !weekScroll.current) return
    const scroller = weekScroll.current, previous = weekViewport.current
    if (previous?.period === windowFrom) scroller.scrollTop = previous.top
    else {
      const hours = scroller.querySelectorAll<HTMLElement>('.mote-calendar__hour')
      scroller.scrollTop = (hours[Math.max(0, selectedHour - 2)]?.offsetTop ?? 0) - (hours[0]?.offsetTop ?? 0)
    }
    weekViewport.current = { period: windowFrom, top: scroller.scrollTop }
  // Re-entry restores user scroll; countdown ticks and new records never move it.
  }, [active, timed, mode, windowFrom, source.observed])
  const title = mode === 'upcoming' ? 'Upcoming' : mode === 'month' ? start.toFormat('LLLL yyyy') : mode === 'day' ? gridStart.toFormat('ccc, LLL d')
    : gridStart.toFormat('LLL d') + ' – ' + gridStart.plus({ days: cellCount - 1 }).toFormat('LLL d, yyyy')
  function focusArrangement(container: HTMLElement | null, scheduleId: string) {
    if (!visible.current) return
    const element = [...container?.querySelectorAll<HTMLElement>('[data-schedule-id]') ?? []].find(element => element.dataset.scheduleId === scheduleId)
    const details = element?.querySelector<HTMLDetailsElement>('details')
    if (details) { details.open = true; details.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true }) }
    element?.scrollIntoView?.({ block: 'nearest' })
  }
  function showSaved(record: ContinuousProgressLoop) {
    if (!byId.has(record.loopId)) clearSearchFilters()
    showCalendarSource(record)
    setMode('upcoming'); chooseDate(DateTime.fromMillis(record.nextCheckAt, { zone: timezone }))
    if (record.status === 'stopped') setShowEnded(true)
    if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current)
    focusFrame.current = requestAnimationFrame(() => focusArrangement(surface.current, record.loopId))
  }
  function revealArrangement(scheduleId: string) {
    const saved = byId.get(scheduleId)
    if (saved) showSaved(saved.record)
  }
  function selectHour(date: DateTime, hour: number, focus = false) {
    chooseDate(date); setSelectedHour(hour)
    if (focus) {
      if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current)
      const key = date.toISODate()! + ':' + hour
      focusFrame.current = requestAnimationFrame(() => { if (visible.current) grid.current?.querySelector<HTMLButtonElement>(`[data-calendar-hour="${key}"]`)?.focus() })
    }
  }
  function hourKey(event: KeyboardEvent<HTMLButtonElement>, date: DateTime, hour: number) {
    const offset = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: 0, ArrowRight: 0 }[event.key]
    if (offset === undefined) return
    const nextDate = date.plus({ days: event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0 })
    let nextHour = hour + offset
    while (offset && nextHour >= 0 && nextHour < 24 && !hourly.has(nextDate.toISODate()! + ':' + nextHour)) nextHour += offset
    if (!hourly.has(nextDate.toISODate()! + ':' + nextHour)) return
    event.preventDefault(); selectHour(nextDate, nextHour, true)
  }
  return <div ref={surface} className="mote-calendar calendar-schedules mote-details__content" role="tabpanel" aria-label="Mote calendar">
    <div className="mote-calendar__surface">
    <header className="mote-calendar__toolbar" aria-label="Calendar controls">
      <div className="mote-calendar__navigation">{mode !== 'upcoming' ? <><button type="button" aria-label={'Previous ' + mode.replace('-', ' ')} onClick={() => movePeriod(-1)}><ChevronLeft size={16} aria-hidden /></button>
        <button type="button" aria-label={'Next ' + mode.replace('-', ' ')} onClick={() => movePeriod(1)}><ChevronRight size={16} aria-hidden /></button>
        </> : null}<h4>{title}</h4>{mode !== 'upcoming' ? <button type="button" className="mote-calendar__today" onClick={() => { const date = DateTime.fromMillis(now, { zone: timezone }); chooseDate(date, false, true); setSelectedHour(date.hour) }}>Today</button> : null}</div>
      <div className="mote-calendar__filter-tools">
        <button type="button" ref={searchTrigger} aria-label="Search and filter arrangements" title="Search and filter arrangements" aria-expanded={searchOpen} data-applied={Boolean(normalizedSearch || statusFilter !== 'all')}
          onClick={() => setSearchOpen(open => !open)}><Search size={15} aria-hidden /></button>
        <button type="button" aria-label="Hide heartbeats" title={hideHeartbeat ? 'Show heartbeats' : 'Hide heartbeats'} aria-pressed={hideHeartbeat}
          onClick={() => setHideHeartbeat(hidden => !hidden)}><Heartbeat size={15} aria-hidden /><span>{hideHeartbeat ? 'Heartbeats hidden' : 'Hide heartbeats'}</span></button>
      </div>
      <SurfaceModeSwitch value={mode} active={active} ariaLabel="Calendar view" options={[{ value: 'day', label: 'Day' }, { value: 'three-days', label: '3 Days' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }, { value: 'upcoming', label: 'Upcoming' }]} onChange={changeMode} />
      <div className="mote-calendar__subscribe-tools">
        <Button type="button" className="mote-calendar__saved-button" onClick={() => setSubscriptionsOpen(value => !value)} aria-expanded={subscriptionsOpen}>
          <CalendarSources size={14} aria-hidden />Subscriptions
        </Button>
        <Button type="button" className="mote-calendar__discover-button" ref={subscribeTrigger} aria-haspopup="dialog" onClick={openCatalog}>
          <Plus size={14} aria-hidden />Subscribe
        </Button>
      </div>
      <Button variant="primary" className="mote-calendar__create" ref={createTrigger} aria-haspopup="dialog" aria-label="New arrangement" title="New arrangement" onClick={event => prepare(event.currentTarget)}><Plus size={14} aria-hidden /><span>New<span className="mote-calendar__create-label"> arrangement</span></span></Button>
    </header>
    <div className="mote-calendar__content">
    {subscriptionsOpen ? <aside className="mote-calendar__subscriptions" aria-label="Subscribed schedules">
      <h4>Subscribed schedules</h4>
      <ul>
        <li>
          <input type="checkbox" aria-label="Show Automatic care on calendar" checked={!hideHeartbeat}
            onChange={event => setHideHeartbeat(!event.target.checked)} />
          <ScheduleThumbnail entry={automaticCare} timing={careSource.schedule} avatar={avatar} compact />
          <div className="mote-calendar__subscription-copy">
            <span className="mote-calendar__subscription-title">Automatic care</span>
            <small>{careSource.schedule ? scheduleRuleLabel(careSource.schedule) + ' · ' : ''}{careSource.label}</small>
            {mote.target ? <button className="mote-calendar__manage-care" type="button" aria-label="Manage automatic care"
              onClick={event => manageCare(event.currentTarget)}>Manage</button> : null}
          </div>
        </li>
        {[...personalCalendars].map(([key, author]) => {
          const label = personalLabels.get(key) || author.agentSessionId
          return <li key={key}>
            <input type="checkbox" aria-label={'Show Personal calendar for ' + label} title={author.hostId + ' · ' + author.agentSessionId}
              checked={!hiddenPersonalCalendars.has(key)} onChange={event => {
                const show = event.target.checked
                setHiddenPersonalCalendars(previous => toggleSource(previous, key, show))
              }} />
            <span className="mote-calendar__personal-icon"><Person size={17} aria-hidden /></span>
            <div className="mote-calendar__subscription-copy">
              <span className="mote-calendar__subscription-title">Personal calendar</span><small>{label}</small>
            </div>
          </li>
        })}
        {subscriptions.map(({ record, title, discussion }) => {
        const details = 'subscription-details-' + record.loopId
        return <li key={record.loopId}>
          <input type="checkbox" aria-label={`Show ${title} on calendar`} aria-describedby={details} checked={!hiddenSubscriptions.has(record.loopId)}
            onChange={event => {
              const show = event.target.checked
              setHiddenSubscriptions(previous => toggleSource(previous, record.loopId, show))
            }} />
          {record.subscription ? <ScheduleThumbnail entry={record.subscription.definition} timing={record} avatar={avatar} compact /> : null}
          <div className="mote-calendar__subscription-copy"><button type="button" className="mote-calendar__subscription-title"
            onClick={() => showSaved(record)}>{title}</button><div className="mote-calendar__subscription-meta" id={details}>
            <small>{discussion}</small><small>{scheduleRuleLabel(record)} · {scheduleStateLabel(record, now)}</small>
          </div></div>
        </li>
        })}
      </ul>
      {!source.observed ? <p>Subscriptions could not be confirmed.</p> : null}
    </aside> : null}
    <div className="mote-calendar__board">
    {searchOpen ? <div className="mote-calendar__filters" role="search" aria-label="Find calendar arrangements" onKeyDown={event => {
      if (event.key === 'Escape') { event.stopPropagation(); setSearchOpen(false); searchTrigger.current?.focus() }
    }}>
      <input type="search" aria-label="Search arrangements" placeholder="Search arrangements or discussions" ref={searchInput} value={search} onChange={event => setSearch(event.target.value)} />
      <select aria-label="Arrangement status" value={statusFilter} onChange={event => setStatusFilter(event.target.value as typeof statusFilter)}>
        <option value="all">All statuses</option><option value="active">Active</option><option value="paused">Paused</option><option value="stopped">Ended</option>
      </select>
      {filtering ? <button type="button" onClick={showAllSources}>Clear filters</button> : null}
    </div> : null}
    {emptyFilter ? <div role="status" className="mote-calendar__filter-empty">No matching arrangements {!searchOpen ? <button type="button" onClick={showAllSources}>Show all</button> : null}</div> : null}
    {!queries.length || source.error ? <div className="calendar-schedules__notice" role="status"><p>{!queries.length ? scope.issue || scope.topic.readError || 'The current arrangement scope is unconfirmed.' : source.error} Last confirmed arrangements are kept.</p>{queries.length ? <Button type="button" onClick={source.refresh}>Retry arrangements</Button> : null}</div> : null}
    {navigationIssue ? <p role="status" className="calendar-schedules__notice">{navigationIssue}</p> : null}
    {mode !== 'upcoming' && queries.length > 0 && !source.error && source.observed && !source.records.length ? <div className="mote-calendar__empty"><strong>No arrangements yet</strong><p>Choose a date to schedule work for this Mote.</p></div> : null}
    {mode === 'upcoming' ? <section aria-label="Upcoming arrangements">
      {ordered.length ? <ol className="calendar-schedules__list" aria-label="Upcoming arrangements">{ordered.map(record => row(record))}</ol>
        : emptyFilter ? null : queries.length > 0 && !source.error && source.observed ? <div className="mote-calendar__empty"><strong>{ended ? 'No upcoming arrangements' : 'Time for a first arrangement'}</strong><p>{ended ? 'Ended arrangements are available below.' : 'Save a reminder or countdown for a Mote discussion. It will appear here.'}</p></div>
          : <p className="continuous-progress-control__help">{source.error || !queries.length ? 'Arrangements have not been confirmed.' : 'Reading arrangements…'}</p>}
      {ended && statusFilter !== 'stopped' ? <label className="mote-calendar__ended"><input type="checkbox" checked={showEnded} onChange={event => setShowEnded(event.target.checked)} />Show ended ({ended})</label> : null}
    </section> : <div className="mote-calendar__workspace" data-detail={detailsOpen}>
      <div className="mote-calendar__canvas" ref={grid} data-days={timed ? cellCount : 7} style={{ '--mote-calendar-days': timed ? cellCount : 7 } as CSSProperties}>
        {!timed ? <div className="mote-calendar__weekdays" aria-hidden="true">{visibleDates.slice(0, 7).map(date => <span key={date.weekday}>{date.toFormat('ccc')}</span>)}</div> : null}
        <div className="mote-calendar__grid" role="group" aria-label={title + ' dates'} data-view={mode}>
          {visibleDates.map(date => {
            const key = date.toISODate()!, groups = days.get(key) ?? []
            const planned = groups.reduce((sum, group) => sum + group.planned, 0)
            const lines = timed ? [] : calendarCellLines(groups, receiptLines.get(date.toMillis()) ?? [], record => scheduleStateLabel(record, minute))
            return <div className="mote-calendar__cell" key={key} data-outside-month={mode === 'month' && date.month !== start.month} data-selected={selected === key} data-today={key === today}
              onClick={event => { if (!(event.target as HTMLElement).closest('button')) prepare(event.currentTarget.querySelector('button') ?? event.currentTarget, date) }}>
              <button type="button" className="mote-calendar__date" data-mote-date={key}
                aria-label={date.toFormat('cccc, LLLL d, yyyy') + ', ' + groups.length + ' arrangements, ' + planned + ' planned'} aria-pressed={selected === key} tabIndex={selected === key ? 0 : -1}
                onClick={event => { chooseDate(date); openPeriod(event.currentTarget) }} onKeyDown={event => dateKey(event, date)}><span>{date.day}</span>{timed ? <strong>{date.toFormat('ccc')}</strong> : null}{planned ? <small>{formatCount.format(planned)}<span> planned</span></small> : null}</button>
              {!timed ? <div className="mote-calendar__previews">{lines.slice(0, 3).map(line =>
                <button key={line.record.loopId + line.text} type="button" className="mote-calendar__point" data-calendar-schedule-id={line.record.loopId} data-heartbeat={isMoteHeartbeatSchedule(line.record, heartbeatSourceId) || undefined} data-attention={line.attention}
                  aria-label={describeLine(line)} title={describeLine(line)}
                  onClick={event => { chooseDate(date); openPeriod(event.currentTarget) }}>
                  {lineContent(line)}
                </button>)}
                {lines.length > 3 ? <button type="button" className="mote-calendar__more" onClick={event => { chooseDate(date); openPeriod(event.currentTarget) }}>+{lines.length - 3} more</button> : null}</div> : null}
            </div>
          })}
        </div>
        {timed ? <div ref={weekScroll} className="mote-calendar__week-scroll" aria-label="Arrangement hours" onScroll={event => {
          if (visible.current) weekViewport.current = { period: windowFrom, top: event.currentTarget.scrollTop }
        }}><div className="mote-calendar__week-timeline">
          {hoursOfDay.map(hour => <div className="mote-calendar__hour" key={hour}><time>{hourLabel(hour)}</time><div className="mote-calendar__hour-days">
            {visibleDates.map(date => {
              const key = date.toISODate()!, slotKey = key + ':' + hour, slot = hourly.get(slotKey)
              const groups = slot?.groups ?? [], planned = groups.reduce((sum, group) => sum + group.planned, 0)
              const lines = calendarCellLines(groups, slot ? receiptLines.get(slot.window.from) ?? [] : [], record => scheduleStateLabel(record, minute))
              const recorded = lines.reduce((sum, line) => sum + (line.recorded ?? 0), 0)
              const emptyFuture = !!slot && !lines.length && slot.window.from > now
              return <div className="mote-calendar__hour-day" key={key}>
                <button type="button" className="mote-calendar__bucket" data-calendar-hour={slotKey} data-calendar-planned={planned} disabled={!slot}
                  aria-label={date.toFormat('cccc, LLLL d') + ' at ' + hourLabel(hour) + ', ' + formatCount.format(planned) + ' planned' + (recorded ? ', ' + recorded + ' recorded' : '') + (emptyFuture ? ', prepare arrangement' : '')}
                  aria-description={lines.length ? lines.slice(0, 3).map(describeLine).join('; ') : undefined}
                  aria-pressed={key === selected && hour === selectedHour} tabIndex={key === selected && hour === selectedHour ? 0 : -1}
                  onClick={event => {
                    selectHour(date, hour)
                    if (emptyFuture) prepare(event.currentTarget, date, hourLabel(hour))
                    else openPeriod(event.currentTarget)
                  }} onKeyDown={event => hourKey(event, date, hour)}>
                  {lines.slice(0, 3).map(line => <span key={line.record.loopId + line.text} className="mote-calendar__rate" data-heartbeat={isMoteHeartbeatSchedule(line.record, heartbeatSourceId) || undefined} data-attention={line.attention}
                    title={describeLine(line)}>
                    {lineContent(line)}
                  </span>)}
                  {lines.length > 3 ? <small className="mote-calendar__more">+{lines.length - 3} more</small> : null}
                  {!slot ? <small>Skipped hour</small> : null}
                </button>
                {slot ? <button type="button" className="mote-calendar__slot" tabIndex={-1} aria-label={'Prepare arrangement ' + date.toFormat('cccc, LLLL d') + ' at ' + hourLabel(hour)} aria-haspopup="dialog" onClick={event => { setSelectedHour(hour); prepare(event.currentTarget, date, hourLabel(hour)) }}><Plus size={12} aria-hidden /></button> : null}
              </div>
            })}
          </div></div>)}
        </div></div> : null}
        <footer className="mote-calendar__legend"><span>{timezone}</span><span>{timed ? 'Events by hour' : 'Events by day'}</span>{history.partial ? <span role="status">Recorded events partially available <button type="button" onClick={history.retry}>Retry calendar</button></span> : history.busy ? <span role="status">Reading recorded events…</span> : null}</footer>
      </div>
      {detailsInvoker.current ? <section ref={periodReader} className="mote-calendar__day" hidden={!detailsOpen} inert={!detailsOpen}
        aria-label={detailsOpen ? 'Selected day arrangements' : undefined} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); closePeriod() } }}>
        <header className="mote-calendar__period-heading">
          <div className="mote-calendar__period-title">
            <h4 ref={periodTitle} tabIndex={-1}>{selectedDate.toFormat('cccc, LLLL d')}</h4>
            {timed || selectedCount > 0 ? <div className="mote-calendar__period-meta">
              {timed ? <span>{hourLabel(selectedHour)}{eventWindow ? '–' + DateTime.fromMillis(eventWindow.to, { zone: timezone }).toFormat('HH:mm') : ''}</span> : null}
              {selectedCount ? <p className="mote-calendar__plan-total"><strong>{formatCount.format(selectedCount)}</strong> planned</p> : null}
            </div> : null}
          </div>
          {!timed ? <Button type="button" className="mote-calendar__open-day" onClick={() => changeMode('day')}>Open day</Button> : null}
          <button className="mote-calendar__period-close" type="button" aria-label="Close period details" onClick={closePeriod}><Close size={16} aria-hidden /></button>
        </header>
        <section className="mote-calendar__window-info" aria-label={timed ? 'Selected hour' : 'Selected date'}
          key={selected + ':' + (timed ? selectedHour : 'day')}>
          {source.observed && eventWindow ? <MoteCalendarEvents heartbeatSourceId={heartbeatSourceId}
            key={JSON.stringify([retained.current, eventWindow.from, eventWindow.to])} window={eventWindow}
            schedules={byId} items={selectedEvents} timezone={timezone} now={now}
            active={active && detailsOpen && queries.length > 0} onOpenRule={revealArrangement} onOpenDiscussion={openDiscussion} />
            : <p className="mote-calendar__period-empty">{source.observed ? 'This hour does not exist in the calendar timezone.' : 'Arrangements are unconfirmed.'}</p>}
          {selectedCount && timed && selectedSlot ? <MoteCalendarTimes heartbeatSourceId={heartbeatSourceId} items={selectedPlans}
            schedules={byId} timezone={timezone} now={now} repeatedHour={selectedSlot.window.to - selectedSlot.window.from > 3_600_000} onOpen={revealArrangement} /> : null}
        </section>
      </section> : null}
    </div>}
    </div></div></div>
    {catalogOpen ? <ScheduleSubscriptionDialog key={scheduleScopeKey} draftKey={'mote-schedule-subscribe:' + scheduleScopeKey}
      records={source.records} mote={mote} avatar={avatar} timezone={timezone} trigger={subscribeTrigger}
      care={careSource} onManageCare={manageCare}
      onClose={() => setCatalogScope(undefined)} onReceipt={source.accept}
      onView={record => { setCatalogScope(undefined); setSubscriptionsOpen(true); showSaved(record) }} /> : null}
    {(catalogOpen || sourcesOpen) && careScope === scheduleScopeKey ? <MoteQuickModeDialog key={scheduleScopeKey} scope={scope} reference={reference} view="care"
      onOpenPath={path => useAppStore.getState().openFile(path, undefined, undefined, scope.workspace.id)}
      onClose={() => { setCareScope(undefined); care.refresh() }} returnFocus={() => careControl.current} /> : null}
    <ScheduleCreateForm draftKey={'mote-schedule-create:' + scheduleScopeKey}
      mote={mote} onReceipt={source.accept} records={source.records} initialDate={selected} defaultKind="once" calendarEditor={{ active, selection: createRequest, trigger: createTrigger }} onShowSaved={showSaved} />
  </div>
}

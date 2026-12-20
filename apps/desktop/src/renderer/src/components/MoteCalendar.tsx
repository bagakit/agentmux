import { moteScheduleScope } from '../lib/schedule-draft'
import { scheduleDefinitionPrompt, type ScheduleHistoryEntry } from '@agentmux/core/schedule-rpc'
import { isMoteHeartbeatSchedule, motePresenceSourceId } from '@agentmux/core/mote-preferences'
import { Button } from '@agentmux/client-ui/components/Button'
import { requestDesktopFocusWorkfaceReveal } from '../lib/desktop-presentation'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DateTime } from 'luxon'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import { projectScheduleOccurrences, sliceScheduleOccurrences } from '@agentmux/core/schedule-calendar'
import { automationCalendarTimezone, resolveAutomationPreferences } from '../../../shared/automation-preferences'
import type { SessionSnapshot } from '../../../shared/contracts'
import type { MoteWorkfaceScope } from '../lib/mote-workface'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { locateHookDiscussion, locateScheduleDiscussion, matchesScheduleDiscussion } from '../lib/mote-schedule-discussion'
import { agentSessionPresentationIndex } from '../lib/session-presentation'
import { useScheduleClock } from '../lib/schedule-clock'
import { useMoteScheduleRecords } from '../lib/mote-schedule-records'
import { useAppStore } from '../store'
import { useSpaceContentPresentation } from '../lib/space-content-presentation'
import { useCalendarReceipts } from '../lib/mote-calendar-receipts'
import { threadLabels } from '../lib/mote-automation'
import { ContextSyncStatus } from './ContextSyncStatus'
import { calendarPreviewAt, useCalendarHooks, type CalendarPreviewLine } from '../lib/mote-calendar-hooks'
import { calendarDayWindow, dayStart } from '../lib/calendar-windows'
import { CalendarGrid, hourLabel, useCalendarRange, type CalendarGridMode, type CalendarViewport } from './CalendarGrid'
import { calendarScheduleGroups } from '../lib/mote-calendar-range'
import { SurfaceModeSwitch } from './SurfaceModeSwitch'
import { ScheduleArrangementRow, scheduleCalendarLabel, scheduleRuleLabel, scheduleStateLabel } from './ScheduleArrangementRow'
import { ScheduleCreateForm, type CalendarCreateSelection } from './ScheduleCreateForm'
import '../styles/mote-calendar-filter.css'
import { MoteCalendarContext } from './MoteCalendarContext'
import { MoteCalendarTimes } from './MoteCalendarTimes'
import { MoteCalendarEvents } from './MoteCalendarEvents'
import { MoteCalendarOccurrenceEditor } from './MoteCalendarOccurrenceEditor'
import { ScheduleSubscriptionDialog } from './ScheduleSubscriptionDialog'
import { ScheduleThumbnail } from './ScheduleThumbnail'
import { topicSpaceIconTarget } from '../lib/space-object-appearance'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { MoteQuickModeDialog } from './MoteQuickMode'
import { useMoteHeartbeatReading } from '../lib/mote-heartbeat-reading'
import { moteHeartbeatReadingPresentation } from '../lib/mote-heartbeat-presentation'

const Search = semanticIconComponent('action.search')
const ChevronLeft = semanticIconComponent('navigation.back')
const ChevronRight = semanticIconComponent('navigation.forward')
const Plus = semanticIconComponent('action.create')
const Heartbeat = semanticIconComponent('object.heartbeat')
const CalendarSources = semanticIconComponent('object.schedule')
const automaticCare = { source: 'official', reference: { scheduleId: 'mote-heartbeat' } } as const
const Close = semanticIconComponent('action.close')
type CalendarMode = CalendarGridMode | 'upcoming'
const formatCount = new Intl.NumberFormat()

function toggleSource(previous: ReadonlySet<string>, key: string, show: boolean) {
  const next = new Set(previous)
  if (show) next.delete(key)
  else next.add(key)
  return next
}

function calendarSource(record: ContinuousProgressLoop, heartbeatSourceId: string) {
  if (isMoteHeartbeatSchedule(record, heartbeatSourceId)) return 'care'
  return record.subscription ? 'subscription' : 'personal'
}

/** Exact directory facts only. A logical path or scratch container never grants scope. */
export function MoteCalendar({ scope, reference, active, openRequest, onSelectDiscussion }: {
  scope: MoteWorkfaceScope; reference?: WorkbenchProjectionSelection | null | undefined; active: boolean
  onSelectDiscussion?: (reference: WorkbenchProjectionSelection) => boolean
  openRequest?: { scheduleId: string } | undefined
}) {
  const heartbeatSourceId = useMemo(() => motePresenceSourceId({ hostId: scope.workspace.hostId, moteId: scope.topic.id }), [scope.workspace.hostId, scope.topic.id])
  const contentPresentation = useSpaceContentPresentation()
  const { source, target, query } = useMoteScheduleRecords(scope, active)
  const mote = { target: scope.issue || scope.topic.readError ? null : target,
    title: scope.topic.title, path: scope.topic.physicalDirectoryPath }
  const [timezone] = useState(() => automationCalendarTimezone(resolveAutomationPreferences(useAppStore.getState().config?.automation)))
  const [mode, setMode] = useState<CalendarMode>('month')
  const now = useScheduleClock(active, mode === 'upcoming' ? 1000 : 60000)
  const [selected, setSelected] = useState(() => DateTime.now().setZone(timezone).toISODate()!)
  const [period, setPeriod] = useState(selected)
  const [occurrenceEditor, setOccurrenceEditor] = useState<{ from: number; scheduleId: string; originalAt: number; invoker: HTMLElement }>()
  const [selectedHour, setSelectedHour] = useState(() => DateTime.fromMillis(now, { zone: timezone }).hour)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const detailsInvoker = useRef<HTMLElement | null>(null)
  const periodReader = useRef<HTMLDivElement>(null)
  const periodTitle = useRef<HTMLHeadingElement>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<ContinuousProgressLoop['status'] | 'all'>('all')
  const [hideHeartbeat, setHideHeartbeat] = useState(false)
  const [subscriptionsOpen, setSubscriptionsOpen] = useState(false)
  const [catalogScope, setCatalogScope] = useState<string>()
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const avatarTarget = topicSpaceIconTarget(scope.workspace, scope.topic, bindings)
  const avatarIcon = useAppStore(state => avatarTarget ? state.spaceObjectIcons[avatarTarget.key] ?? null : null)
  const avatar = <SpaceObjectIcon kind="mote" name={scope.topic.title} manualIcon={avatarIcon}
    avatarWorkspaceId={avatarTarget?.avatarTarget?.workspaceId} avatarTopicId={avatarTarget?.avatarTarget?.topicId}
    avatarObjectKey={avatarTarget?.avatarTarget?.objectKey} visible={false} />
  const [hiddenSubscriptions, setHiddenSubscriptions] = useState<ReadonlySet<string>>(() => new Set())
  const [hidePersonalCalendar, setHidePersonalCalendar] = useState(false)
  useLayoutEffect(() => {
    if (active) return
    setHideHeartbeat(false)
    setHidePersonalCalendar(false)
    setHiddenSubscriptions(previous => previous.size ? new Set() : previous)
  }, [active])
  const subscribeTrigger = useRef<HTMLButtonElement>(null)
  const scheduleScopeKey = moteScheduleScope(scope)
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
  const careControl = useRef<HTMLButtonElement>(null)
  const [careScope, setCareScope] = useState<string>()
  const searchTrigger = useRef<HTMLButtonElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const normalizedSearch = search.trim().toLocaleLowerCase()
  const hiddenSources = Number(hideHeartbeat) + Number(hidePersonalCalendar) + hiddenSubscriptions.size
  const filtering = Boolean(normalizedSearch || hiddenSources || statusFilter !== 'all')
  function clearSearchFilters() { setSearch(''); setStatusFilter('all') }
  function showAllSources() {
    clearSearchFilters()
    setHideHeartbeat(false)
    setHiddenSubscriptions(new Set())
    setHidePersonalCalendar(false)
  }
  useEffect(() => { if (searchOpen) searchInput.current?.focus() }, [searchOpen])
  const [showEnded, setShowEnded] = useState(false), [navigationIssue, setNavigationIssue] = useState<string>()
  const [createRequest, setCreateRequest] = useState<CalendarCreateSelection>()
  const createTrigger = useRef<HTMLButtonElement>(null)
  const surface = useRef<HTMLDivElement>(null), focusFrame = useRef<number | undefined>(undefined)
  const weekViewport = useRef<CalendarViewport | undefined>(undefined)
  const visible = useRef(active); visible.current = active
  useEffect(() => () => { if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current) }, [])
  const labels = useAppStore(useMemo(() => {
    const targets = new Map<string, { record: ContinuousProgressLoop; positions: number[] }>()
    source.records.forEach((record, position) => {
      if (record.moteWork?.kind === 'internal') return
      const key = JSON.stringify([record.hostId, record.agentSessionId, record.providerId, record.workspacePath])
      const target = targets.get(key)
      if (target) target.positions.push(position)
      else targets.set(key, { record, positions: [position] })
    })
    let sessions: readonly SessionSnapshot[] | undefined
    let labels: (string | undefined)[] = []
    return (state: ReturnType<typeof useAppStore.getState>) => {
      if (!active || !targets.size || sessions === state.sessions) return labels
      sessions = state.sessions
      const index = agentSessionPresentationIndex(state.sessions)
      let next = labels
      for (const { record, positions } of targets.values()) {
        const candidates = index.get(record.agentSessionId)?.filter(session => matchesScheduleDiscussion(session, record)) ?? []
        const label = candidates.length === 1 ? candidates[0]!.label : undefined
        if (label === labels[positions[0]!]) continue
        if (next === labels) next = labels.slice()
        for (const position of positions) next[position] = label
      }
      labels = next
      return labels
    }
  }, [active, source.records]))
  const subscriptions = useMemo(() => source.records.flatMap((record, index) => record.subscription && record.status !== 'stopped'
    ? [{ record, title: record.subscription.definition.title, discussion: record.moteWork?.kind === 'internal'
      ? threadLabels[record.moteWork.thread] : labels[index] ?? record.agentSessionId }] : []), [source.records, labels])
  function openCatalog() { setCatalogScope(scheduleScopeKey) }
  function manageCare(control: HTMLButtonElement) { careControl.current = control; setCareScope(scheduleScopeKey) }
  function showCalendarSource(record: ContinuousProgressLoop) {
    const kind = calendarSource(record, heartbeatSourceId)
    if (kind === 'care') setHideHeartbeat(false)
    if (kind === 'personal') setHidePersonalCalendar(false)
    if (kind === 'subscription' && hiddenSubscriptions.has(record.loopId))
      setHiddenSubscriptions(previous => toggleSource(previous, record.loopId, true))
  }
  function openDiscussion(record: ContinuousProgressLoop, occurrence?: Pick<ScheduleHistoryEntry, 'agentSessionId'>) {
    const state = useAppStore.getState()
    revealDiscussion(locateScheduleDiscussion(state, record, reference, occurrence))
  }
  function openHookThread(agentSessionId: string) {
    revealDiscussion(locateHookDiscussion(useAppStore.getState(), scope.workspace.hostId, scope.topic.physicalDirectoryPath, agentSessionId, reference))
  }
  function revealDiscussion(original: ReturnType<typeof locateScheduleDiscussion>) {
    const state = useAppStore.getState()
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
        ? threadLabels[record.moteWork.thread]
        : labels[index]
      if (statusFilter !== 'all' && record.status !== statusFilter) return
      const kind = calendarSource(record, heartbeatSourceId)
      if (kind === 'care' && hideHeartbeat) return
      if (kind === 'subscription' && hiddenSubscriptions.has(record.loopId)) return
      if (kind === 'personal' && hidePersonalCalendar) return
      if (normalizedSearch && ![record.subscription?.definition.title, scheduleDefinitionPrompt(record), discussion, kind === 'care' ? 'Heartbeat 心跳' : '']
        .some(text => text?.toLocaleLowerCase().includes(normalizedSearch))) return
      rows.set(record.loopId, { record, discussion })
    })
    return rows
  }, [source.records, labels, hideHeartbeat, heartbeatSourceId, hiddenSubscriptions, hidePersonalCalendar, normalizedSearch, statusFilter])
  const visibleRecords = useMemo(() => Array.from(byId.values(), item => item.record), [byId])
  const records = useMemo(() => visibleRecords.filter(record => record.status !== 'stopped'), [visibleRecords])
  const ended = visibleRecords.length - records.length
  const emptyFilter = filtering && source.complete && source.records.length > 0 && !visibleRecords.length
  const range = useCalendarRange(mode === 'upcoming' ? 'month' : mode, DateTime.fromISO(period, { zone: timezone }))
  const { timed, monthStart, gridStart, cellCount, windowFrom, windowTo, visibleDates, hourWindows } = range
  const selectedDate = DateTime.fromISO(selected, { zone: timezone })
  const minute = Math.floor(now / 60000) * 60000
  const occurrences = useMemo(() => active && mode !== 'upcoming'
    ? projectScheduleOccurrences(visibleRecords, { from: windowFrom, to: windowTo }, minute)
      .filter(item => item.kind === 'last-accepted' || byId.get(item.scheduleId)?.record.status !== 'stopped') : [],
  [active, mode, visibleRecords, byId, windowFrom, windowTo, minute])
  const days = useMemo(() => {
    return new Map(visibleDates.map(date => {
      const window = calendarDayWindow(date)
      const groups = calendarScheduleGroups(sliceScheduleOccurrences(occurrences, window), byId, minute)
      return [date.toISODate()!, { window, groups, planned: groups.reduce((sum, group) => sum + group.planned, 0) }]
    }))
  }, [visibleDates, occurrences, byId, minute])
  const hourly = useMemo(() => new Map(active ? [...hourWindows].map(([key, window]) => {
    const items = sliceScheduleOccurrences(occurrences, window)
    const groups = calendarScheduleGroups(items, byId, minute)
    return [key, { items, window, groups, planned: groups.reduce((sum, group) => sum + group.planned, 0) }]
  }) : []), [active, hourWindows, occurrences, byId, minute])
  const bucketStarts = useMemo(() => timed ? Array.from(hourWindows.values(), window => window.from) : visibleDates.map(dayStart), [timed, hourWindows, visibleDates])
  const forecasts = useMemo(() => new Map([...(timed ? hourly : days).values()].map(slot => [slot.window.from, slot.groups])),
    [timed, hourly, days])
  const dueLabel = useCallback((record: ContinuousProgressLoop) => scheduleStateLabel(record, minute), [minute])
  const calendarVisible = active && mode !== 'upcoming'
  const history = useCalendarReceipts(visibleRecords, bucketStarts, windowTo, JSON.stringify(query), calendarVisible,
    calendarVisible && Boolean(target) && source.observed && windowFrom <= now, forecasts, dueLabel)
  const [hookRefresh, refreshHooks] = useState(0)
  const hookTarget = calendarVisible && statusFilter === 'all' && 'hook chat events context ready'.includes(normalizedSearch) ? target : null
  const hooks = useCalendarHooks(hookTarget, { from: windowFrom, to: windowTo }, calendarVisible, now, hookRefresh, bucketStarts)
  const noHooks = !hooks.busy && !hooks.failed && !hooks.buckets.size
  const [periodFocus, setPeriodFocus] = useState<{ date: string; scheduleId: string | undefined; at: number }>()
  function openPeriod(invoker: HTMLElement, focus?: typeof periodFocus) {
    detailsInvoker.current = invoker
    setPeriodFocus(focus)
    setDetailsOpen(true)
  }
  function closePeriod() {
    setOccurrenceEditor(undefined)
    setDetailsOpen(false)
    if (detailsInvoker.current?.isConnected) detailsInvoker.current.focus({ preventScroll: true })
  }
  function lineTitle(line: CalendarPreviewLine) {
    if (!line.record) return 'Hook'
    const heartbeat = isMoteHeartbeatSchedule(line.record, heartbeatSourceId)
    if (!line.recorded || heartbeat || line.record.moteWork && line.record.moteWork.kind !== 'internal') return scheduleCalendarLabel(line.record, heartbeat, line.at)
    return line.originalLabel ? scheduleCalendarLabel(line.record, false, line.at, line.originalLabel) : 'Scheduled input'
  }
  const localTime = useMemo(() => new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit' }), [timezone])
  function lineText(line: CalendarPreviewLine) {
    if (line.planned && line.planned > 1) return formatCount.format(line.planned) + ' planned'
    const time = localTime.format(line.at)
    if (line.record?.moteWork && line.record.moteWork.kind !== 'internal' && line.recorded && line.recorded > 1) return formatCount.format(line.recorded) + ' published'
    if (line.recorded && line.recorded > 1) return line.text + ' ×' + formatCount.format(line.recorded)
    return time + ' · ' + line.text
  }
  function lineContent(line: CalendarPreviewLine) {
    const heartbeat = line.record && isMoteHeartbeatSchedule(line.record, heartbeatSourceId)
    const count = line.recorded ?? line.planned ?? 0
    return <>
      {heartbeat ? <Heartbeat size={13} aria-hidden /> : <span>{lineTitle(line)}</span>}
      <small>{lineText(line)}</small>
      <b aria-hidden="true">{line.attention ? '!' : line.recorded ? '✓' : ''}{count > 1 || (heartbeat && line.planned) ? '×' + formatCount.format(count) : ''}</b>
    </>
  }
  function describeLine(line: CalendarPreviewLine) {
    const label = lineTitle(line) + ' · ' + lineText(line)
    return line.lastAt && line.lastAt !== line.at ? label + ' (' + localTime.format(line.at) + '–' + localTime.format(line.lastAt) + ')' : label
  }
  function chooseDate(date: DateTime, changePeriod = false) {
    const key = date.toISODate()!
    setSelected(key)
    if (changePeriod || mode !== 'three-days' || date.toMillis() < windowFrom || date.toMillis() >= windowTo) setPeriod(key)
  }
  function changeMode(value: CalendarMode) {
    setDetailsOpen(false); setPeriod(selected); setMode(value)
  }
  function movePeriod(direction: 1 | -1) {
    chooseDate(mode === 'month' ? monthStart.plus({ months: direction }) : gridStart.plus({ days: direction * cellCount }), true)
  }
  function prepare(anchor: HTMLElement, date: DateTime = selectedDate, time = timed ? hourLabel(selectedHour) : undefined) {
    chooseDate(date)
    setCreateRequest(previous => ({ sequence: (previous?.sequence ?? 0) + 1, date: date.toISODate()!, timezone, anchor, ...(time ? { time } : {}) }))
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
  const editing = detailsOpen && occurrenceEditor?.from === eventWindow?.from ? occurrenceEditor : undefined
  const editedRecord = editing && byId.get(editing.scheduleId)?.record
  function editOccurrence(scheduleId: string, originalAt: number, invoker: HTMLElement) {
    if (eventWindow) setOccurrenceEditor({ from: eventWindow.from, scheduleId, originalAt, invoker })
  }
  function closeOccurrenceEditor() {
    setOccurrenceEditor(undefined)
    requestAnimationFrame(() => {
      if (editing?.invoker.isConnected) editing.invoker.focus({ preventScroll: true })
      else periodTitle.current?.focus({ preventScroll: true })
    })
  }

  useLayoutEffect(() => {
    if (periodReader.current) periodReader.current.scrollTop = 0
  }, [eventWindow?.from, eventWindow?.to])
  useLayoutEffect(() => {
    if (detailsOpen) periodTitle.current?.focus({ preventScroll: true })
  }, [detailsOpen])
  const selectedCount = (timed ? selectedSlot?.planned : days.get(selected)?.planned) ?? 0
  const selectedEvents = useMemo(() => eventWindow ? sliceScheduleOccurrences(occurrences, eventWindow) : [],
    [occurrences, eventWindow?.from, eventWindow?.to])
  const selectedPlans = useMemo(() => selectedEvents.filter(item => item.kind !== 'last-accepted'), [selectedEvents])
  const ordered = useMemo(() => [...(showEnded || statusFilter === 'stopped' ? visibleRecords : records)]
    .sort((a, b) => a.nextCheckAt - b.nextCheckAt || a.loopId.localeCompare(b.loopId)), [showEnded, statusFilter, visibleRecords, records])
  const title = mode === 'upcoming' ? 'Upcoming' : range.title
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
  function hourInfo(slotKey: string) {
    const slot = hourly.get(slotKey)
    const preview = slot && calendarPreviewAt(slot.window.from, history.cells, hooks.buckets)
    const emptyFuture = !!slot && !preview?.count && slot.window.from > now
    return { slot, preview, emptyFuture }
  }
  return <div ref={surface} className="mote-calendar calendar-schedules mote-details__content" role="tabpanel" aria-label="Mote calendar">
    <div className="mote-calendar__surface">
    <header className="mote-calendar__toolbar" aria-label="Calendar controls">
      <div className="mote-calendar__navigation">{mode !== 'upcoming' ? <><button type="button" aria-label={'Previous ' + mode.replace('-', ' ')} onClick={() => movePeriod(-1)}><ChevronLeft size={16} aria-hidden /></button>
        <button type="button" aria-label={'Next ' + mode.replace('-', ' ')} onClick={() => movePeriod(1)}><ChevronRight size={16} aria-hidden /></button>
        </> : null}<div className="mote-calendar__date-heading"><h4>{title}</h4>
          <span title={timezone} aria-label={'Calendar time zone ' + timezone}>{timezone.replace(/^.*\//u, '').replace(/_/g, ' ')}</span></div>{mode !== 'upcoming' ? <button type="button" className="mote-calendar__today" onClick={() => { const date = DateTime.fromMillis(now, { zone: timezone }); chooseDate(date, true); setSelectedHour(date.hour) }}>Today</button> : null}</div>
      <div className="mote-calendar__filter-tools">
        <button type="button" ref={searchTrigger} aria-label="Search and filter arrangements" title="Search and filter arrangements" aria-expanded={searchOpen} data-applied={Boolean(normalizedSearch || statusFilter !== 'all')}
          onClick={() => setSearchOpen(open => !open)}><Search size={15} aria-hidden /></button>
        <button type="button" aria-label="Hide heartbeats" title={hideHeartbeat ? 'Show heartbeats' : 'Hide heartbeats'} aria-pressed={hideHeartbeat}
          onClick={() => setHideHeartbeat(hidden => !hidden)}><Heartbeat size={15} aria-hidden /><span>{hideHeartbeat ? 'Heartbeats hidden' : 'Hide heartbeats'}</span></button>
      </div>
      <SurfaceModeSwitch value={mode} active={active} ariaLabel="Calendar view" options={[{ value: 'day', label: 'Day' }, { value: 'three-days', label: '3 Days' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }, { value: 'upcoming', label: 'Upcoming' }]} onChange={changeMode} />
      <div className="mote-calendar__subscribe-tools">
        <MoteCalendarContext key={JSON.stringify(mote.target)} active={active} target={mote.target}
          name={mote.title} archived={scope.topic.moteArchive?.state === 'archived'} />
        <Button type="button" className="mote-calendar__saved-button" onClick={() => setSubscriptionsOpen(value => !value)} aria-expanded={subscriptionsOpen}>
          <CalendarSources size={14} aria-hidden />Sources{hiddenSources ? <small className="mote-calendar__hidden-count">{hiddenSources} hidden</small> : null}
        </Button>
        <Button type="button" className="mote-calendar__discover-button" ref={subscribeTrigger} aria-haspopup="dialog" onClick={openCatalog}>
          <Plus size={14} aria-hidden />Subscribe
        </Button>
      </div>
      <Button variant="primary" className="mote-calendar__create" ref={createTrigger} aria-haspopup="dialog" aria-label="New arrangement" title="New arrangement" onClick={event => prepare(event.currentTarget)}><Plus size={14} aria-hidden /><span>New<span className="mote-calendar__create-label"> arrangement</span></span></Button>
    </header>
    <div className="mote-calendar__content">
    {subscriptionsOpen ? <aside className="mote-calendar__subscriptions" aria-label="Subscribed schedules">
      <h4>Show on calendar</h4>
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
        <li>
          <input type="checkbox" aria-label={'Show Personal calendar for ' + scope.topic.title}
            checked={!hidePersonalCalendar} onChange={event => setHidePersonalCalendar(!event.target.checked)} />
          <span className="mote-calendar__personal-icon" aria-hidden>{avatar}</span>
          <div className="mote-calendar__subscription-copy">
            <span className="mote-calendar__subscription-title">Personal calendar</span><small>{scope.topic.title}</small>
          </div>
        </li>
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
    {emptyFilter && noHooks ? <div role="status" className="mote-calendar__filter-empty">No matching arrangements {!searchOpen ? <button type="button" onClick={showAllSources}>Show all</button> : null}</div> : null}
    {!target || source.error ? <div className="calendar-schedules__notice" role="status"><p>{!target ? scope.issue || scope.topic.readError || 'The current arrangement scope is unconfirmed.' : source.error} Last confirmed arrangements are kept.</p>{target ? <Button type="button" onClick={source.refresh}>Retry arrangements</Button> : null}</div> : null}
    {navigationIssue ? <p role="status" className="calendar-schedules__notice">{navigationIssue}</p> : null}
    {mode !== 'upcoming' && Boolean(target) && source.complete && !source.records.length && noHooks ? <div className="mote-calendar__empty"><strong>No arrangements yet</strong><p>Choose a date to schedule work for this Mote.</p></div> : null}
    {mode === 'upcoming' ? <section aria-label="Upcoming arrangements">
      {ordered.length ? <ol className="calendar-schedules__list" aria-label="Upcoming arrangements">{ordered.map(record => row(record))}</ol>
        : emptyFilter ? null : target && source.complete ? <div className="mote-calendar__empty"><strong>{ended ? 'No upcoming arrangements' : 'Time for a first arrangement'}</strong><p>{ended ? 'Ended arrangements are available below.' : 'Save a reminder or countdown for a Mote discussion. It will appear here.'}</p></div>
          : <p className="continuous-progress-control__help">{source.error || !target ? 'Arrangements have not been confirmed.' : 'Reading arrangements…'}</p>}
      {ended && statusFilter !== 'stopped' ? <label className="mote-calendar__ended"><input type="checkbox" checked={showEnded} onChange={event => setShowEnded(event.target.checked)} />Show ended ({ended})</label> : null}
    </section> : <div className="mote-calendar__workspace" data-detail={detailsOpen}>
      <CalendarGrid prefix="mote-calendar" range={range} selected={selected} selectedHour={selectedHour} today={today}
        active={active} hoursLabel="Arrangement hours" hoursReady={source.observed} viewport={weekViewport}
        onSelect={(date, hour) => { chooseDate(date); if (hour !== undefined) setSelectedHour(hour) }}
        onOpenDate={(_, button) => openPeriod(button)}
        onEmptyDate={(date, anchor) => prepare(anchor, date)}
        onOpenHour={(date, hour, button) => {
          if (hourInfo(date.toISODate()! + ':' + hour).emptyFuture) prepare(button, date, hourLabel(hour))
          else openPeriod(button)
        }}
        renderDay={({ date, key, selected: chosen }) => {
          const day = days.get(key), planned = day?.planned ?? 0
          const preview = timed || !day ? undefined : calendarPreviewAt(day.window.from, history.cells, hooks.buckets)
          const lines = preview?.lines ?? [], count = preview?.count ?? 0
          return {
            attributes: { 'data-mote-date': key },
            description: (day?.groups.length ?? 0) + ' arrangements, ' + planned + ' planned',
            summary: planned ? <small>{formatCount.format(planned)}<span> planned</span></small> : null,
            content: !timed && <div className="mote-calendar__previews">{lines.map(line =>
              <button key={line.record ? line.record.loopId + line.text : 'hook'} type="button" className="mote-calendar__point" data-calendar-schedule-id={line.record?.loopId} data-hook={!line.record || undefined} data-heartbeat={line.record && isMoteHeartbeatSchedule(line.record, heartbeatSourceId) || undefined} data-attention={line.attention}
                aria-label={describeLine(line)} title={describeLine(line)} tabIndex={chosen ? 0 : -1}
                onClick={event => { chooseDate(date); openPeriod(event.currentTarget, { date: key, scheduleId: line.record?.loopId, at: line.record ? line.at : line.lastAt }) }}>
                {lineContent(line)}
              </button>)}
              {count > 3 ? <button type="button" className="mote-calendar__more" tabIndex={chosen ? 0 : -1} onClick={event => { chooseDate(date); openPeriod(event.currentTarget) }}>+{count - 3} more</button> : null}</div>
          }
        }}
        renderHour={({ date, hour, slotKey }) => {
          const { slot, preview, emptyFuture } = hourInfo(slotKey)
          const planned = slot?.planned ?? 0
          const lines = preview?.lines ?? [], count = preview?.count ?? 0, recorded = preview?.recorded ?? 0
          return {
            attributes: { 'data-calendar-planned': planned },
            description: formatCount.format(planned) + ' planned' + (recorded ? ', ' + recorded + ' recorded' : '') + (emptyFuture ? ', prepare arrangement' : ''),
            details: lines.length ? lines.map(describeLine).join('; ') : undefined,
            content: <>
              {lines.map(line => <span key={line.record ? line.record.loopId + line.text : 'hook'} className="mote-calendar__rate" data-hook={!line.record || undefined} data-heartbeat={line.record && isMoteHeartbeatSchedule(line.record, heartbeatSourceId) || undefined} data-attention={line.attention}
                title={describeLine(line)}>
                {lineContent(line)}
              </span>)}
              {count > 3 ? <small className="mote-calendar__more">+{count - 3} more</small> : null}
            </>,
            action: slot ? <button type="button" className="mote-calendar__slot" tabIndex={-1} aria-label={'Prepare arrangement ' + date.toFormat('cccc, LLLL d') + ' at ' + hourLabel(hour)} aria-haspopup="dialog" onClick={event => { setSelectedHour(hour); prepare(event.currentTarget, date, hourLabel(hour)) }}><Plus size={12} aria-hidden /></button> : null
          }
        }}>
        <footer className="mote-calendar__legend"><span>{timed ? 'Events by hour' : 'Events by day'}</span>{history.partial ? <span role="status">Recorded events partially available <button type="button" onClick={history.retry}>Retry calendar</button></span> : history.busy ? <span role="status">Reading recorded events…</span> : null}
          {hooks.available && <ContextSyncStatus />}
          {hooks.failed ? <span role="status">Hook history unavailable <button type="button" onClick={hooks.retry}>Retry hooks</button></span>
            : hooks.available ? <button type="button" disabled={hooks.busy} onClick={() => refreshHooks(id => id + 1)}>Refresh hooks</button> : null}
        </footer>
      </CalendarGrid>
      {detailsInvoker.current ? <section className="mote-calendar__day" hidden={!detailsOpen} inert={!detailsOpen}
        aria-label={detailsOpen ? 'Selected day arrangements' : undefined} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); closePeriod() } }}>
        <header className="mote-calendar__period-heading">
          <div className="mote-calendar__period-title">
            <h4 ref={periodTitle} tabIndex={-1}>
              <span>{selectedDate.toFormat('cccc')}</span>{' '}{selectedDate.toFormat('LLLL d')}
            </h4>
            {timed || selectedCount > 0 ? <div className="mote-calendar__period-meta">
              {timed ? <span>{hourLabel(selectedHour)}{eventWindow ? '–' + DateTime.fromMillis(eventWindow.to, { zone: timezone }).toFormat('HH:mm') : ''}</span> : null}
              {selectedCount ? <p className="mote-calendar__plan-total"><strong>{formatCount.format(selectedCount)}</strong> planned</p> : null}
            </div> : null}
          </div>
          {!timed ? <button type="button" className="mote-calendar__reader-action" onClick={() => changeMode('day')}>Open day</button> : null}
          <button className="mote-calendar__period-close" type="button" aria-label="Close period details" onClick={closePeriod}><Close size={16} aria-hidden /></button>
        </header>
        <div className="mote-calendar__period-scroll" ref={periodReader}>
          <section className="mote-calendar__window-info" aria-label={timed ? 'Selected hour' : 'Selected date'}
            key={selected + ':' + (timed ? selectedHour : 'day')}>
            {editedRecord && editing ? <MoteCalendarOccurrenceEditor key={JSON.stringify([editing.scheduleId, editing.originalAt])}
              record={editedRecord} originalAt={editing.originalAt} timezone={timezone} now={now} accept={source.accept}
              close={closeOccurrenceEditor} openSeries={() => { closeOccurrenceEditor(); revealArrangement(editing.scheduleId) }} /> : null}
            {eventWindow ? <MoteCalendarEvents heartbeatSourceId={heartbeatSourceId} hookTarget={hookTarget} hookRefresh={hookRefresh} schedulesObserved={source.observed}
              key={JSON.stringify([query, eventWindow.from, eventWindow.to])} window={eventWindow}
              schedules={byId} items={selectedEvents} timezone={timezone} now={now}
              focusOccurrence={periodFocus?.date === selected ? periodFocus : undefined} editing={editing}
              active={active && detailsOpen && Boolean(target)} onOpenRule={revealArrangement} onOpenDiscussion={openDiscussion} onOpenHookThread={openHookThread} onEditOccurrence={editOccurrence} />
              : <p className="mote-calendar__period-empty">This hour does not exist in the calendar timezone.</p>}
            {selectedPlans.length && timed && selectedSlot ? <MoteCalendarTimes heartbeatSourceId={heartbeatSourceId} items={selectedPlans}
              schedules={byId} timezone={timezone} now={now} repeatedHour={selectedSlot.window.to - selectedSlot.window.from > 3_600_000} onOpen={revealArrangement} onEditOccurrence={editOccurrence} /> : null}
          </section>
        </div>
      </section> : null}
    </div>}
    </div></div></div>
    {catalogOpen ? <ScheduleSubscriptionDialog key={scheduleScopeKey} draftKey={'mote-schedule-subscribe:' + scheduleScopeKey}
      records={source.records} recordsComplete={source.arrangementsRead} onRefreshRecords={source.refresh} mote={mote} avatar={avatar} timezone={timezone} trigger={subscribeTrigger}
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

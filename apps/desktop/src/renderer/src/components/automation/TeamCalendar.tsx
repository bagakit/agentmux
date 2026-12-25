import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DateTime } from 'luxon'
import { automationRuleKey, type Row } from '@agentmux/automation'
import { automationRuleLabel, automationTargetRole, type AutomationCalendarProps, type AutomationOccurrence } from '@agentmux/client-ui/automation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { sliceScheduleOccurrences } from '@agentmux/core/schedule-calendar'
import { automationCalendarTimezone, resolveAutomationPreferences } from '../../../../shared/automation-preferences'
import { useAppStore } from '../../store'
import { CalendarGrid, useCalendarRange, type CalendarViewport } from '../CalendarGrid'
import { SurfaceModeSwitch } from '../SurfaceModeSwitch'
import { occurrenceStatus, teamCalendar, type CalendarBucket, type Layers, type TeamItem } from './team-calendar'
import { hourSummary, MemberDay } from './MemberDay'
import './team-calendar.css'

const Prior = semanticIconComponent('navigation.back')
const Next = semanticIconComponent('navigation.forward')
const Goal = semanticIconComponent('object.goal')
const Continuous = semanticIconComponent('object.automation-continuous')
const Event = semanticIconComponent('object.broadcast')
const Original = semanticIconComponent('object.automation')
const History = semanticIconComponent('object.history')
const Heartbeat = semanticIconComponent('object.heartbeat')
const Mote = semanticIconComponent('object.mote')
const Agent = semanticIconComponent('object.agent')
const modes = [
  { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' },
  { value: 'agenda', label: 'Agenda' }, { value: 'members', label: 'Members' },
] as const
const dayModes = [{ value: 'time', label: 'By time' }, { value: 'members', label: 'By member' }] as const
const allLayers: Layers = { mote: true, agent: true, original: true, heartbeat: true }
type Mode = typeof modes[number]['value']

export function useTeamCalendar() {
  const [zone] = useState(() => automationCalendarTimezone(resolveAutomationPreferences(useAppStore.getState().config?.automation)))
  const [period, setPeriod] = useState<DateTime>(() => DateTime.now().setZone(zone))
  const [mode, setMode] = useState<Mode>('week')
  const [layers, setLayers] = useState<Layers>({ mote: true, agent: true, original: true, heartbeat: false })
  const [hour, setHour] = useState<number>(period.hour)
  const [drill, setDrill] = useState<{ date: DateTime; hour?: number; trigger: string }>()
  const [groupBy, setGroupBy] = useState<'time' | 'members'>('time')
  const viewport = useRef<CalendarViewport | undefined>(undefined)
  const range = useCalendarRange(mode === 'month' ? 'month' : 'week', period)
  const { windowFrom, windowTo } = range
  const window = useMemo(() => ({ from: windowFrom, to: windowTo }), [windowFrom, windowTo])
  return { zone, period, setPeriod, mode, setMode, range, window, layers, setLayers, hour, setHour, viewport, drill, setDrill, groupBy, setGroupBy }
}

function explanation(row: Row) {
  if (row.issue === 'preparation-unconfirmed') return 'Preparation is unconfirmed. Check the original arrangement before resuming.'
  if (row.assignment) return 'The directory lists the sender and audience type. Publication does not confirm member delivery.'
  if (row.inputUnconfirmed) return 'The original conversation has not confirmed acceptance. Check its receipt before resuming.'
  if (row.origin === 'goal') return 'The supervisor checks this Goal before deciding whether to continue.'
  if (row.origin === 'heartbeat') return 'The original Mote manages this recurring check.'
  switch (row.ref.kind) {
    case 'progress': return 'Checks whether the original Agent can continue. A check may leave the conversation unchanged.'
    case 'event': return 'Runs only when the subscribed event occurs.'
    case 'recording': return 'Records observations without scheduling a message.'
    case 'schedule': return 'A planned time does not confirm delivery.'
  }
}

const stamp = (at: number, zone: string) => DateTime.fromMillis(at, { zone }).toFormat('ccc, LLL d yyyy · HH:mm ZZ')

type AgentLinks = { agentLink?: ((row: Row, options?: { tabIndex?: number }) => ReactNode) | undefined }

export function TeamRuleFacts({ row, slot, zone, agentLink }: AgentLinks & { row: Row; slot: AutomationOccurrence | undefined; zone: string }) {
  // A compact interval may have been sliced at a day or hour boundary. Verify the
  // exact instant against this Host's latest projection, not an older selection.
  const current = slot && row.occurrences && sliceScheduleOccurrences(row.occurrences, { from: slot.at, to: slot.at + 1 })
    .find(value => value.scheduleId === slot.scheduleId && value.revision === slot.revision &&
      value.kind === slot.kind && value.originalAt === slot.originalAt)
  const role = automationTargetRole(row)
  const targetLabel = role === 'assigned' ? 'Assigned by' : role === 'receiver' ? 'Receiver'
    : row.target.kind === 'legacy' ? 'Original target' : 'Role unconfirmed'
  const type = row.target.kind === 'mote' ? 'Mote' : row.target.kind === 'agent' ? 'Agent' : row.target.kind === 'thread' ? 'Thread' : 'Session'
  return <section className={slot ? 'team-calendar__selected' : undefined}>
    <h3>{slot ? 'Selected occurrence' : 'Rule source'}</h3>
    {slot && (current ? <>
      <p><strong>{stamp(slot.at, zone)}</strong></p>
      {slot.originalAt !== undefined && <p>Originally {stamp(slot.originalAt, zone)}</p>}
      <p>{occurrenceStatus({ row, slot }, Date.now())}</p>
    </> : <p data-tone="warn">This occurrence changed or is no longer in view. Select it again to check the time.</p>)}
    <dl>
      <dt>{targetLabel}</dt><dd>{agentLink?.(row) ?? (type === row.target.label ? type : type + ' · ' + row.target.label)}</dd>
      {row.assignment && <><dt>Audience</dt><dd>{row.assignment.kind === 'direct' ? 'Direct' : 'Group'}</dd></>}
      <dt>Source</dt><dd>{row.origin === 'goal' ? 'Goal supervision' : row.origin === 'heartbeat' ? 'Mote heartbeat'
        : row.origin === 'subscription' ? 'Subscription' : row.origin === 'manual' ? 'Manual' : 'Other'}</dd>
    </dl>
    <p>{explanation(row)}</p>
  </section>
}

const noHours = new Map<string, { from: number; to: number }>()
type Props = AutomationCalendarProps & AgentLinks & { calendar: ReturnType<typeof useTeamCalendar> }

export function TeamCalendar({ calendar, rows, missingCalendars, now, partial, loading, hostName, onChoose, isSelected, onViewRules, typeFilter, typeFilters, agentLink, onViewChecks }: Props) {
  const { range, zone, period, setPeriod, mode, setMode, layers, setLayers, hour, setHour, viewport } = calendar
  const { visibleDates, hourWindows } = range
  const today = DateTime.fromMillis(now, { zone })
  const root = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(false)
  const { drill, setDrill, groupBy, setGroupBy } = calendar
  const enteringDay = useRef(false)
  const returnFocus = useRef<string | undefined>(undefined)
  const [showAllChecks, setShowAllChecks] = useState(false)
  const heartbeatOnly = typeFilter === 'heartbeat'
  const explicitHeartbeat = heartbeatOnly || typeFilters?.includes('heartbeat')
  const visibleLayers = useMemo(() => heartbeatOnly ? allLayers : explicitHeartbeat ? { ...layers, heartbeat: true } : layers,
    [layers, heartbeatOnly, explicitHeartbeat])
  useLayoutEffect(() => {
    const element = root.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.width) setNarrow(entry.contentRect.width < 650)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const view = narrow && mode === 'week' ? 'agenda' : mode
  const activeHours = view === 'week' || drill?.hour !== undefined ? hourWindows : noHours
  const { days, hourly, missing: missingRows, checks, events, heartbeats, hidden } = useMemo(
    () => teamCalendar(rows, visibleDates, activeHours, visibleLayers, now, explicitHeartbeat), [rows, visibleDates, activeHours, visibleLayers, now, explicitHeartbeat])
  const total = visibleDates.reduce((sum, date) =>
    view === 'month' && date.month !== range.monthStart.month ? sum : sum + (days.get(date.toISODate()!)?.planned ?? 0), 0)
  const firstHour = Math.min(...Array.from(hourly.keys(), key => Number(key.slice(key.lastIndexOf(':') + 1))))
  const clock = useMemo(() => new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' }), [zone])
  const dayKey = drill?.date.toISODate() ?? (view === 'members' ? period.toISODate() : undefined)
  const members = drill ? groupBy === 'members' : view === 'members'
  const missing = new Set([...missingRows, ...missingCalendars])
  const limited = partial || missing.size > 0
  const empty = loading ? 'Reading schedules…' : limited ? 'No schedules in the loaded range.' : 'No schedules in this period.'
  function select(date: DateTime, time?: number) {
    setPeriod(date)
    if (time !== undefined) setHour(time)
  }
  function move(delta: number) {
    const next = delta === 0 ? today : period.plus(view === 'month' ? { months: delta } : view === 'members' ? { days: delta } : { weeks: delta })
    select(next, delta === 0 ? today.hour : hour)
    setDrill(undefined)
  }
  function openDay(date: DateTime, time?: number) {
    const key = date.toISODate()!
    const slot = time !== undefined ? hourly.get(key + ':' + time) : undefined
    if (slot?.items.length === 1) {
      const item = slot.items[0]!
      onChoose(item.row, item.slot)
      return
    }
    enteringDay.current = true
    setGroupBy('time')
    setDrill({ date, ...(time !== undefined && { hour: time }), trigger: time === undefined
      ? '[data-calendar-date="' + key + '"]' : '[data-calendar-hour="' + key + ':' + time + '"]' })
  }
  function closeDay() {
    returnFocus.current = drill?.trigger
    setDrill(undefined)
  }
  useLayoutEffect(() => {
    if (drill && enteringDay.current) {
      enteringDay.current = false
      root.current?.querySelector<HTMLButtonElement>('.team-calendar__back')?.focus()
    } else if (returnFocus.current) {
      root.current?.querySelector<HTMLButtonElement>(returnFocus.current)?.focus({ preventScroll: true })
      returnFocus.current = undefined
    }
  }, [drill])
  function details(item: TeamItem) {
    return [stamp(item.slot.at, zone), item.row.title, item.row.target.label, hostName(item.row),
      occurrenceStatus(item, now), item.slot.repeat && item.slot.repeat.count > 1 ? item.slot.repeat.count + ' occurrences' : ''].filter(Boolean).join(' · ')
  }
  function content(item: TeamItem, link: ReactNode) {
    const { row, slot } = item
    const Target = row.origin === 'heartbeat' ? Heartbeat : row.target.kind === 'mote' ? Mote : row.target.kind === 'agent' ? Agent : Original
    const status = occurrenceStatus(item, now)
    // The recipient has its own line. Only collapse a whole repeated phrase,
    // never a partial match such as "发布" in "发布说明".
    const target = row.target.label
    const rest = target && row.title.startsWith(target) ? row.title.slice(target.length) : ''
    const joiner = rest.startsWith('的') ? '的' : rest.startsWith(' · ') ? ' · ' : ''
    const compact = joiner && rest.length > joiner.length
    return <>
      <span className="team-calendar__who"><time>{clock.format(slot.at)}</time>{!link && <><Target size={12} aria-hidden />
        <span>{row.target.label}</span></>}</span>
      <strong title={row.title} data-repeat-target={compact || undefined}>
        <bdi>{compact ? <><span>{target}{joiner}</span>{rest.slice(joiner.length)}</> : row.title}</bdi>
      </strong>
      {row.assignment && <small>{row.assignment.kind === 'direct' ? 'Direct assignment' : 'Group assignment'}</small>}
      {slot.repeat && slot.repeat.count > 1 && <small>×{slot.repeat.count}</small>}
      {status !== 'Planned' && status !== 'Next due' && <small>{status}</small>}
    </>
  }
  function point(item: TeamItem, agenda = false) {
    const label = details(item)
    const link = agentLink?.(item.row)
    const event = <button type="button" key={item.key} className="team-calendar__event" data-kind={item.row.target.kind}
      title={label} aria-label={label} aria-pressed={isSelected?.(item.row, item.slot)} onClick={() => onChoose(item.row, item.slot)}>
      {content(item, link)}
      {agenda && <span className="team-calendar__source">{hostName(item.row)} · {automationRuleLabel(item.row)}</span>}
    </button>
    return link ? <div className="team-calendar__pair" data-kind={item.row.target.kind} key={item.key}>{event}{link}</div> : event
  }
  const drillItems = dayKey ? (drill?.hour === undefined ? days.get(dayKey) : hourly.get(dayKey + ':' + drill.hour)) : undefined
  function summary(bucket?: CalendarBucket, records?: string) {
    return (bucket?.planned ?? 0).toLocaleString() + ' planned' + (records ? ' · ' + records : '')
  }
  const timeWindow = dayKey ? summary(drillItems) : total.toLocaleString() + ' planned'
  const hiddenRules = hidden > 0 && !loading && !days.size
  const noEntries = !loading && !limited && !days.size && rows.length > 0
  const unit = drill?.hour !== undefined ? 'hour' : 'day'
  const noSlots = loading ? empty : limited ? 'No loaded schedules for this ' + unit + '.' : 'No schedules for this ' + unit + '.'
  const showEmpty = !days.size && !hiddenRules && !noEntries
  const filteredChecks = !!typeFilters?.length && !typeFilters.some(kind => kind === 'schedule' || kind === 'heartbeat')
  return <div ref={root} className="team-calendar" data-automation-back={drill ? true : undefined}>
    <div className="team-calendar__nav">
      {drill ? <button type="button" className="team-calendar__back" data-automation-calendar-back onClick={closeDay}><Prior size={15} />Back to calendar</button>
        : <>
          <button type="button" onClick={() => move(0)}>Today</button>
          <button type="button" aria-label="Previous period" onClick={() => move(-1)}><Prior size={16} /></button>
          <button type="button" aria-label="Next period" onClick={() => move(1)}><Next size={16} /></button>
        </>}
      <h3 aria-live="polite">{drill ? drill.date.toFormat('ccc, LLL d, yyyy') +
        (drill.hour === undefined ? '' : ' · ' + String(drill.hour).padStart(2, '0') + ':00') : view === 'members' ? period.toFormat('ccc, LLL d, yyyy') : range.title}</h3>
      {drill && drillItems && <SurfaceModeSwitch<'time' | 'members'> value={groupBy} options={dayModes}
        active ariaLabel="Group by" semantics="pressed" selectionMotion="fade" onChange={setGroupBy} />}
      {!drill && <SurfaceModeSwitch<Mode> value={view} options={narrow ? modes.slice(1) : modes}
        active ariaLabel="Calendar view" semantics="pressed" selectionMotion="fade" onChange={setMode} />}
    </div>
    <div className="team-calendar__legend">
      {heartbeatOnly ? <b>Heartbeats · {heartbeats} {heartbeats === 1 ? 'rule' : 'rules'}</b> : (['mote', 'agent', 'original', 'heartbeat'] as const).map(layer =>
        layer === 'original' && !rows.some(row => row.origin !== 'heartbeat' &&
          (row.target.kind === 'legacy' || row.target.kind === 'thread')) ? null : <label key={layer} data-kind={layer}>
        <input type="checkbox" checked={visibleLayers[layer]} disabled={layer === 'heartbeat' && explicitHeartbeat} onChange={e => setLayers({ ...layers, [layer]: e.currentTarget.checked })} />
        {layer === 'mote' ? 'Motes' : layer === 'agent' ? 'Agents' : layer === 'original' ? 'Original targets' : 'Heartbeats' + (heartbeats ? ' · ' + heartbeats + (heartbeats === 1 ? ' rule' : ' rules') : '')}
      </label>)}
      <span>{loading ? 'Reading…' : (limited ? 'Loaded only · ' : '') + timeWindow} · {zone}</span>
    </div>
    {!loading && missing.size > 0 && <div className="team-calendar__notice" role="status">
      Calendar unavailable on {Array.from(missing).join(', ')}. <button type="button" onClick={() => onViewRules()}>View rules</button>
    </div>}
    {filteredChecks && onViewChecks && !loading ? <div className="team-calendar__notice" role="status">
      These types have no calendar times. <button type="button" onClick={onViewChecks}>View checks <Next size={13} /></button>
    </div> : (hiddenRules || noEntries) && <div className="team-calendar__notice" role="status">
      {hiddenRules ? <>
        {hidden} {hidden === 1 ? 'rule hidden by calendar filters.' : 'rules hidden by calendar filters.'}
        <button type="button" onClick={() => setLayers(allLayers)}>Show hidden</button>
      </> : <>No dated schedules here. <button type="button" onClick={() => onViewRules()}>View rules</button></>}
    </div>}
    {members && drillItems ? <MemberDay agentLink={agentLink} items={drillItems.items} zone={zone} now={now} hostName={hostName} isSelected={isSelected} onChoose={onChoose} />
    : dayKey ? <div className="team-calendar__agenda">
      {drillItems?.items.map(item => point(item, true)) ?? (!filteredChecks && (days.size || showEmpty) && <p>{noSlots}</p>)}
    </div> : view === 'agenda' ? <div className="team-calendar__agenda">
      {visibleDates.map(date => {
        const key = date.toISODate()!, bucket = days.get(key)
        return bucket && <section key={key}><h4>{date.toFormat('cccc, LLL d')}</h4>{bucket.items.map(item => point(item, true))}</section>
      })}
      {showEmpty && !filteredChecks && <p>{empty}</p>}
    </div> : <CalendarGrid range={range} prefix="team-calendar" selected={period.toISODate()!} selectedHour={hour}
      today={today.toISODate()!} viewport={viewport} scrollHour={Number.isFinite(firstHour) ? firstHour : hour - 2} hoursReady={!!hourly.size || !loading && !partial} hoursLabel="Team schedule hours"
      onSelect={select} onOpenDate={date => openDay(date)} onOpenHour={openDay}
      renderDay={({ key, selected }) => {
        const group = days.get(key)
        const records = new Set<string>()
        for (const item of group?.items ?? []) {
          if (item.slot.kind === 'last-accepted' || item.slot.kind === 'skipped' ||
              (item.slot.kind === 'next-due' && (item.row.forecastBlocked || item.slot.at < now)))
            records.add(occurrenceStatus(item, now))
        }
        const marked = [...records].join(' · ')
        return { description: summary(group, marked), summary: group && <small>
          {group.planned ? group.planned.toLocaleString() : null}
          {marked && <span title={marked}><History size={12} aria-hidden /></span>}
        </small>,
          content: !range.timed && group && <div className="team-calendar__previews">
            {group.items.slice(0, 3).map(item => point(item))}
            {group.items.length > 3 && <button type="button" tabIndex={selected ? 0 : -1}
              onClick={() => openDay(DateTime.fromISO(key, { zone }))}>+{group.items.length - 3} more</button>}
          </div> }
      }}
      renderHour={({ slotKey, selected }) => {
        const group = hourly.get(slotKey)
        if (!group) return {}
        const item = group.items[0]!
        const link = agentLink?.(item.row, { tabIndex: selected ? 0 : -1 })
        const sameTime = hourSummary(group.items, zone, now)
        const mixed = group.items.some(other => other.row.target.kind !== item.row.target.kind)
        return { description: summary(group, sameTime), details: group.items.slice(0, 3).map(details).join(' · '),
          attributes: { 'data-kind': mixed ? 'mixed' : item.row.target.kind },
          action: link, content: <>{content(item, link)}{sameTime && <small className="team-calendar__same">{sameTime}</small>}
            {group.items.length > 1 && <small>+{group.items.length - 1} more</small>}</> }
      }}>
      {showEmpty && !filteredChecks && <div className="team-calendar__notice" role="status">{empty}</div>}
    </CalendarGrid>}
    <div className="team-calendar__checks">
      {onViewChecks ? <button type="button" className="team-calendar__open-checks" onClick={onViewChecks}>
        Next checks · from now <Next size={13} />
      </button> : <span>Next checks · from now</span>}
      {checks.slice(0, showAllChecks ? checks.length : 3).map(row => {
        const goal = row.origin === 'goal'
        const original = row.ref.kind === 'legacy'
        const Icon = goal ? Goal : original ? Original : Continuous
        const link = agentLink?.(row)
        const check = <button type="button" key={automationRuleKey(row.ref)} aria-pressed={isSelected?.(row)} onClick={() => onChoose(row)} title={row.title + ' · ' + hostName(row)}>
          <Icon size={15} /><strong>{DateTime.fromMillis(row.nextEligibleAt!, { zone }).toFormat('LLL d HH:mm')}</strong>
          {goal ? 'Goal loop' : original ? 'Original target' : 'Continuous'}{!link && ' · ' + row.target.label}
        </button>
        return link ? <span className="team-calendar__check" key={automationRuleKey(row.ref)}>{check}{link}</span> : check
      })}
      {!checks.length && <span>{loading ? 'Checking…' : limited ? 'None in loaded range' : 'None scheduled'}</span>}
      {checks.length > 3 && <button type="button" aria-expanded={showAllChecks} onClick={() => setShowAllChecks(!showAllChecks)}>
        {showAllChecks ? 'Show fewer' : '+' + (checks.length - 3) + ' more'}</button>}
      {(!typeFilters?.length || typeFilters.includes('event')) && <button className="team-calendar__events" type="button"
        onClick={() => onViewRules('event')}><Event size={15} />Event rules · {events}</button>}
    </div>
  </div>
}

import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { MoteScheduleThreadChoice } from './MoteScheduleThreadChoice'
import { mintObjectId } from '@agentmux/core/object-id'
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ComposerTextarea, TextInput } from '@agentmux/client-ui/input'
import { normalizeScheduleDisplayTitle, parseAgentScheduleCalendar, parseAgentScheduleAfterMs, parseAgentScheduleEveryMs } from '@agentmux/core/schedule'
import { nextCalendarOccurrence } from '@agentmux/core/schedule-calendar'
import type { ContinuousProgressLoop, ContinuousProgressTarget } from '@agentmux/core/continuous-progress-scheduler'
import { parseScheduleRpcParams } from '@agentmux/core/schedule-rpc'
import { DateTime } from 'luxon'
import { Button } from '@agentmux/client-ui/components/Button'
import { useAppStore } from '../store'
import { useLauncherState } from '../lib/launcher-state'
import { useScheduleOperation } from '../lib/schedule-controller'
import { sameScheduleInput, type ScheduleFormDraft, type ScheduleRequest } from '../lib/schedule-draft'
import { resolveAutomationPreferences, automationCalendarTimezone, automationCheckInPolicy } from '../../../shared/automation-preferences'
import { ScheduleCreatePopover } from './ScheduleCreatePopover'
import { ScheduleOperationNotice } from './ScheduleOperationNotice'
import { scheduleRuleLabel } from './ScheduleArrangementRow'

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const targetFields = ['hostId', 'agentSessionId', 'providerId', 'workspacePath'] as const
const calendarPolicies = (fold: ScheduleFormDraft['fold']) => ({ gap: 'skip', fold, monthEnd: 'clamp', overdue: 'latest' } as const)
export type CalendarCreateSelection = { sequence: number; date: string; time?: string; timezone: string; anchor: HTMLElement }
type CalendarEditor = {
  active: boolean
  trigger: RefObject<HTMLButtonElement | null>
  selection?: CalendarCreateSelection | undefined
  discussion?: string | undefined
}

function draftWhen(form: ScheduleFormDraft) {
  if (form.timing === 'everyMs') return `Every ${form.delay} minutes`
  if (form.timing === 'afterMs') return `After ${form.delay} ${form.delayUnit}`
  const repeat = form.kind === 'once' ? form.date : {
    daily: 'Daily', weekly: weekdays[Number(form.weekday) - 1], monthly: 'Monthly · day ' + form.day, yearly: 'Yearly · ' + form.month + '/' + form.day
  }[form.kind]
  return `${repeat} · ${form.time} ${form.timezone}`
}

export function ScheduleCreateForm({ draftKey, target, mote, onReceipt, initialMessage, initialMessageContext, onMessageChange, initialDate, records = [],
  defaultTiming, defaultKind = 'daily', calendarEditor, onShowSaved, embedded = false, reviewDestination, onCreated, onLateSaved, onLeaveOriginal }: {
  draftKey: string; target?: ContinuousProgressTarget | undefined; mote?: { target: MotePreferencesTarget | null; title: string } | undefined; onReceipt(record: ContinuousProgressLoop): void
  initialMessage?: string | undefined; initialMessageContext?: string | undefined; onMessageChange?: ((value: string) => void) | undefined
  initialDate?: string; defaultTiming?: ScheduleFormDraft['timing']; defaultKind?: ScheduleFormDraft['kind']
  records?: readonly ContinuousProgressLoop[]
  calendarEditor?: CalendarEditor
  onShowSaved?: ((record: ContinuousProgressLoop) => void) | undefined
  embedded?: boolean
  onCreated?: () => void
  onLateSaved?: (() => void) | undefined
  reviewDestination?: string | undefined
  onLeaveOriginal?: (() => void) | undefined
}) {
  const [review, setReview] = useState<{ form: ScheduleFormDraft; destination: string }>()
  const timingName = useId()
  const titleHint = useId()
  const [fallback, setFallback] = useState<ScheduleFormDraft>(() => {
    const defaults = resolveAutomationPreferences(useAppStore.getState().config?.automation)
    const timezone = automationCalendarTimezone(defaults)
    return { open: !!initialMessage, timing: defaultTiming ?? (embedded ? 'everyMs' : 'calendar'), kind: defaultKind,
      timezone, time: [9, 0].map(value => String(value).padStart(2, '0')).join(':'),
      date: initialDate,
      weekday: '1', day: '1', month: '1',
      fold: 'earlier', delay: '5', delayUnit: 'minutes', prompt: initialMessage ?? '', checkIn: false, checkInPolicy: automationCheckInPolicy(defaults),
      ...(target ? { target } : {}), ...(initialMessageContext ? { context: initialMessageContext } : {}) }
  })
  const draft = useLauncherState(state => state.drafts[draftKey]?.schedule)
  const saved = draft?.form
  const form = saved ?? fallback
  const displayTitle = normalizeScheduleDisplayTitle(form.displayTitle)
  const titleInvalid = !!form.displayTitle?.trim() && !displayTitle
  const [copyOffered, offerCopy] = useState(!!reviewDestination && !!initialMessage && !!saved && saved.prompt !== initialMessage)
  useLayoutEffect(() => {
    if (!draft?.formOperationId || copyOffered) return
    setFallback(previous => previous.prompt ? { ...previous, prompt: '', open: false } : previous)
  }, [draft?.formOperationId, copyOffered])
  const untouched = useRef<ScheduleFormDraft | undefined>(saved ? undefined : fallback)
  const isUntouched = (value: ScheduleFormDraft) => {
    const baseline = untouched.current
    return baseline !== undefined && sameScheduleInput(baseline, value)
  }
  const [keptDraft, setKeptDraft] = useState(false)
  const [notice, setNotice] = useState<string>()
  const [savedArrangement, setSavedArrangement] = useState<{ key: string; record: ContinuousProgressLoop }>()
  const update = (patch: Partial<ScheduleFormDraft>) => {
    useLauncherState.getState().setScheduleDraft(draftKey, current => ({ form: { ...(current?.form ?? fallback), ...patch } }))
    if (patch.prompt !== undefined) onMessageChange?.(patch.prompt)
  }
  const chooseTiming = (choice: Pick<ScheduleFormDraft, 'timing'> | Pick<ScheduleFormDraft, 'kind'>) => {
    // A copy starts as Once, while a new arrangement starts as Daily.
    // Resolve the first one-time date when it becomes visible, never on return.
    const { timing, kind, date, timezone, time, fold } = { ...form, ...choice }
    if (timing !== 'calendar' || kind !== 'once' || date !== undefined) return update(choice)
    try {
      const next = nextCalendarOccurrence({ kind: 'daily', timezone, time, policies: calendarPolicies(fold) }, Date.now())
      update({ ...choice, date: next === null ? '' : DateTime.fromMillis(next, { zone: timezone }).toISODate()! })
    } catch (error) {
      // Time and zone may still be mid-edit. Leave the date open for manual input.
      update({ ...choice, date: '' })
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }
  const confirmed = (record: ContinuousProgressLoop, request: ScheduleRequest, current: boolean) => {
    if (request.action !== 'create') return
    if (!current) { onLateSaved?.(); return }
    if (!useLauncherState.getState().drafts[draftKey]?.schedule?.form) {
      // Removing a settled draft must not reveal this mount's original copy again.
      const fresh = { ...fallback, prompt: '', open: false }
      untouched.current = fresh
      setFallback(fresh)
    }
    setSavedArrangement({ key: draftKey, record })
    onCreated?.()
  }
  const operation = useScheduleOperation(draftKey, onReceipt, confirmed)
  const original = operation.pending?.action === 'create' ? operation.pending.params : undefined
  const reviewing = !!onLeaveOriginal || (embedded && !!original && draft?.formOperationId !== original.operationId)
  const locked = operation.busy || !!operation.pending
  const openRequest = calendarEditor?.selection
  const anchor = openRequest?.anchor.isConnected ? openRequest.anchor : calendarEditor?.trigger.current ?? null
  const handled = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!openRequest || handled.current === openRequest.sequence) return
    handled.current = openRequest.sequence
    const draft = useLauncherState.getState().drafts[draftKey]?.schedule
    const held = draft?.form ?? fallback
    // Date shortcuts can change automatic defaults, never edited timing or an
    // unresolved request. Persisted input remains owned by the original draft.
    const pristine = !draft?.pending && !operation.busy && isUntouched(held)
    const next: ScheduleFormDraft = { ...held, open: true,
      ...(pristine ? { timing: 'calendar', kind: 'once', date: openRequest.date, timezone: openRequest.timezone, ...(openRequest.time ? { time: openRequest.time } : {}), target } : {}) }
    if (pristine) untouched.current = next
    useLauncherState.getState().setScheduleDraft(draftKey, current => ({
      form: current?.form && current.form !== held ? { ...current.form, open: true } : next
    }))
    setKeptDraft(!pristine)
    if (!draft?.pending) setNotice(undefined)
  }, [openRequest, draftKey])
  function create() {
    if (locked || titleInvalid || !form.prompt.trim()) return
    const exact = form.target ?? target
    if (mote ? !mote.target : !exact) {
      setNotice(mote ? 'The original Mote is unconfirmed. Your arrangement draft is kept.' : 'Choose an exact discussion before saving.'); return
    }
    if (!mote && exact && form.timing === 'calendar' && form.checkIn && records.some(record => record.checkIn && record.status !== 'stopped' &&
      record.hostId === exact.hostId && record.agentSessionId === exact.agentSessionId && record.providerId === exact.providerId && record.workspacePath === exact.workspacePath)) {
      setNotice('A quiet follow-up is already saved for this Agent. Review or cancel that arrangement before saving another.'); return
    }
    try {
      const timing = form.timing === 'everyMs'
        ? { everyMs: parseAgentScheduleEveryMs(Number(form.delay) * 60000) }
        : form.timing === 'afterMs'
        ? { afterMs: parseAgentScheduleAfterMs(Number(form.delay) * ({ seconds: 1000, minutes: 60000, hours: 3600000 }[form.delayUnit])) }
        : { calendar: parseAgentScheduleCalendar({ kind: form.kind, timezone: form.timezone, time: form.time,
          ...(form.kind === 'once' ? { date: form.date } : {}), ...(form.kind === 'weekly' ? { weekday: Number(form.weekday) } : {}),
          ...(form.kind === 'monthly' || form.kind === 'yearly' ? { day: Number(form.day) } : {}),
          ...(form.kind === 'yearly' ? { month: Number(form.month) } : {}),
          policies: calendarPolicies(form.fold) }),
          ...(!mote && form.checkIn ? { checkIn: form.checkInPolicy } : {}) }
      setNotice(undefined)
      if (reviewDestination) {
        if (!targetMatches) { setNotice('The original destination has changed. Choose it again.'); return }
        if (!approved) { setReview({ form, destination: reviewDestination }); return }
        setReview(undefined)
      }
      setSavedArrangement(undefined)
      const destination = mote?.target ? { mote: { target: mote.target, thread: form.thread ?? 'reuse' as const } } : { target: exact! }
      const params = parseScheduleRpcParams('schedule.create', { ...destination, ...timing, ...(displayTitle && { displayTitle }),
        prompt: form.context ? form.prompt + '\n\n' + form.context : form.prompt, operationId: 'schedule-' + mintObjectId() })
      const submitted = !mote && !form.target ? { ...form, target: exact } : form
      if (submitted !== saved) useLauncherState.getState().setScheduleDraft(draftKey, current => ({
        form: current?.form && current.form !== saved ? current.form : submitted
      }))
      void operation.perform({ action: 'create', params })
    } catch (error) { setNotice(error instanceof Error ? error.message : String(error)) }
  }
  const exact = form.target ?? target
  const targetMatches = targetFields.every(key => exact?.[key] === target?.[key])
  const approved = !!review && review.form === form && review.destination === reviewDestination
  const reviewPanel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    // Start at the decision so a short review and its action fit together.
    if (approved) reviewPanel.current?.scrollIntoView?.({ block: 'start' })
  }, [approved])
  const discussion = targetMatches && calendarEditor?.discussion || exact?.agentSessionId
  const messageField = <>
    <label>Message<ComposerTextarea syntax="markdown" aria-label="Arranged message" rows={calendarEditor ? 2 : 3} value={form.prompt} disabled={locked}
      placeholder={mote ? 'What should this Mote do?' : calendarEditor ? 'What should this discussion do?' : undefined} onValueChange={prompt => update({ prompt })} /></label>
    <label>Title (optional)
      <TextInput aria-label="Arrangement title" aria-describedby={titleHint} aria-invalid={titleInvalid || undefined}
        value={form.displayTitle ?? ''} disabled={locked} onChange={event => update({ displayTitle: event.target.value })} />
      <span id={titleHint} className="continuous-progress-control__help">Shown in the Automation directory. Up to 80 characters.</span>
    </label>
    {titleInvalid && <p role="alert" className="calendar-schedules__notice">Use one line of up to 80 characters without control characters.</p>}
  </>
  const moveDraft = openRequest && (form.timing !== 'calendar' || form.kind !== 'once' || form.date !== openRequest.date || form.timezone !== openRequest.timezone ||
    (openRequest.time !== undefined && form.time !== openRequest.time))
  const checkInField = <>
    <label className="calendar-schedules__check"><input type="checkbox" checked={form.checkIn} disabled={locked} aria-label="Enable quiet follow-up"
      onChange={event => update({ checkIn: event.target.checked })} />Quiet follow-up (explicit opt-in)</label>
    {form.checkIn ? <p className="continuous-progress-control__help">at least {form.checkInPolicy.silenceMs / 3600000}h silence; {form.checkInPolicy.minIntervalMs / 3600000}h between attempts; {form.checkInPolicy.dailyBudget} attempts per local day. Quiet hours {form.checkInPolicy.quiet.start}–{form.checkInPolicy.quiet.end}.</p> : null}
  </>
  const requestSummary = (request: NonNullable<typeof original>) => <>
    {request.displayTitle && <p className="schedule-arrangement__message">Title · {request.displayTitle}</p>}
    <p className="continuous-progress-control__help">{request.afterMs === undefined ? scheduleRuleLabel(request) : `Countdown · ${request.afterMs / 1000} seconds`}</p>
    <p className="continuous-progress-control__prompt">{request.prompt}</p>
  </>
  const contents = <>
    {embedded ? <ScheduleOperationNotice operation={operation} revealError /> : null}
    {reviewing && original ? <div className="calendar-schedules__original">{requestSummary(original)}</div> : null}
    {original && !operation.busy && <div className="calendar-schedules__notice">
      <p>The original may still take effect. Saving separately creates another arrangement.</p>
      <Button type="button" onClick={() => { setReview(undefined); void operation.keepCreation(onLeaveOriginal) }}>Keep original and edit separately</Button>
    </div>}
    {draft?.unconfirmedCreations?.length ? <details className="continuous-progress-control__details" onToggle={event => event.stopPropagation()}>
      <summary>Previous requests · {draft.unconfirmedCreations.length}</summary>
      {draft.unconfirmedCreations.map(request => <div key={request.operationId} className="continuous-progress-control__detail-body">
        <code>{request.operationId}</code>
        {requestSummary(request)}
        <Button type="button" disabled={operation.busy} onClick={() => void operation.inspect(request)}>Check saved request</Button>
      </div>)}
    </details> : null}
    {copyOffered && initialMessage && !locked &&
      <p role="note">The original schedule draft was kept. <button type="button" className="automation-button" onClick={() => { update({ prompt: [form.prompt, initialMessage].filter(Boolean).join('\n') }); offerCopy(false) }}>Append current message</button></p>}
    <form className="calendar-schedules__form" hidden={reviewing} onSubmit={event => { event.preventDefault(); create() }}>
      <div className={calendarEditor ? 'schedule-create-popover__body' : 'schedule-create__fields'}>
        {calendarEditor ? messageField : null}
        {calendarEditor && keptDraft && openRequest && moveDraft ? <div className="schedule-create-popover__kept" role="status">
          <span>Existing draft · {draftWhen(form)}</span>
          {!locked ? <Button type="button" onClick={() => {
            update({ timing: 'calendar', kind: 'once', date: openRequest.date, time: openRequest.time ?? form.time, timezone: openRequest.timezone })
            setKeptDraft(false)
          }}>Move draft to {openRequest.date} · {openRequest.time ?? form.time} ({openRequest.timezone}){form.kind === 'once' && form.timing === 'calendar' ? '' : ' · Once'}</Button> : null}
        </div> : null}
        {embedded ? <fieldset className="automation-choice automation-choice--timing" aria-label="Arrangement timing">
          <legend>When</legend>
          {([['everyMs', 'Repeat'], ['calendar', 'Calendar'], ['afterMs', 'Countdown']] as const).map(([value, label]) => <label key={value}>
            <input type="radio" name={timingName} value={value} checked={form.timing === value} disabled={locked} onChange={() => chooseTiming({ timing: value })} /><span>{label}</span>
          </label>)}
        </fieldset> : <label>Timing<select aria-label="Arrangement timing" value={form.timing} disabled={locked}
          onChange={event => chooseTiming({ timing: event.target.value as ScheduleFormDraft['timing'] })}>
          <option value="everyMs">Every few minutes</option><option value="calendar">Calendar time</option><option value="afterMs">Countdown</option></select></label>}
        {form.timing === 'everyMs' ? <label className={embedded ? "automation-interval" : undefined}>Every (minutes)<TextInput aria-label="Repeat interval in minutes" type="number" min="1" step="1" value={form.delay} required disabled={locked} onChange={event => update({ delay: event.target.value })} /></label>
          : form.timing === 'afterMs' ? <div className="calendar-schedules__fields">
          <label>After<TextInput aria-label="Countdown duration" type="number" min="0.001" step="any" value={form.delay} required disabled={locked} onChange={event => update({ delay: event.target.value })} /></label>
          <label>Unit<select aria-label="Countdown unit" value={form.delayUnit} disabled={locked} onChange={event => update({ delayUnit: event.target.value as ScheduleFormDraft['delayUnit'] })}>
            <option value="seconds">Seconds</option><option value="minutes">Minutes</option><option value="hours">Hours</option></select></label>
        </div> : <>
          <div className="calendar-schedules__fields">
            <label>Repeat<select aria-label="Arrangement repeat" value={form.kind} disabled={locked} onChange={event => chooseTiming({ kind: event.target.value as ScheduleFormDraft['kind'] })}>
              <option value="once">Once</option><option value="daily">Every day</option><option value="weekly">Every week</option><option value="monthly">Every month</option><option value="yearly">Every year</option></select></label>
            <label>Local time<TextInput aria-label="Arrangement local time" type="time" value={form.time} required disabled={locked} onChange={event => update({ time: event.target.value })} /></label>
            {form.kind === 'once' ? <label>Date<TextInput aria-label="Arrangement date" type="date" value={form.date} required disabled={locked} onChange={event => update({ date: event.target.value })} /></label> : null}
            {form.kind === 'weekly' ? <label>Weekday<select aria-label="Arrangement weekday" value={form.weekday} disabled={locked} onChange={event => update({ weekday: event.target.value })}>{weekdays.map((day, index) => <option key={day} value={index + 1}>{day}</option>)}</select></label> : null}
            {form.kind === 'monthly' || form.kind === 'yearly' ? <label>Day<TextInput aria-label="Arrangement day" type="number" min="1" max="31" value={form.day} required disabled={locked} onChange={event => update({ day: event.target.value })} /></label> : null}
            {form.kind === 'yearly' ? <label>Month<TextInput aria-label="Arrangement month" type="number" min="1" max="12" value={form.month} required disabled={locked} onChange={event => update({ month: event.target.value })} /></label> : null}
          </div>
          {!mote && !calendarEditor ? checkInField : null}
          <details className="calendar-schedules__rules"><summary>{calendarEditor ? 'Options' : 'Time rules'} · {form.timezone}</summary>
            {!mote && calendarEditor ? checkInField : null}
            <label>IANA time zone<TextInput aria-label="Arrangement time zone" value={form.timezone} required disabled={locked} onChange={event => update({ timezone: event.target.value })} /></label>
            <label>Repeated DST time<select aria-label="Repeated DST time" value={form.fold} disabled={locked} onChange={event => update({ fold: event.target.value as 'earlier' | 'later' })}><option value="earlier">Earlier occurrence</option><option value="later">Later occurrence</option></select></label>
            <p className="continuous-progress-control__help">Nonexistent DST times are skipped. Short months use their last day. After a delay, only the latest due occurrence is eligible.</p>
          </details>
        </>}
        {!calendarEditor ? messageField : null}
        {form.context ? <details className="calendar-schedules__rules"><summary>Request context</summary><p className="calendar-schedules__context">{form.context}</p></details> : null}
        {mote ? <MoteScheduleThreadChoice disabled={locked} value={form.thread ?? 'reuse'} onChange={thread => update({ thread })} /> : null}
        {!mote && !form.target && !target ? <p className="continuous-progress-control__help">Choose an exact discussion to create an arrangement.</p> : null}
        {!mote && form.target && !embedded && !calendarEditor ? <p className="continuous-progress-control__help">Original discussion · {form.target.agentSessionId}</p> : null}
        {!mote && target && form.target && !targetMatches ? <Button type="button" disabled={locked} onClick={() => update({ target })}>Use selected discussion</Button> : null}
        {notice ? <p className="calendar-schedules__notice" role="status">{notice}</p> : null}
        {!calendarEditor || form.timing === 'afterMs' ? <p className="continuous-progress-control__help automation-runtime-note">The Host must be running.{form.timing === 'afterMs' ? ' Countdown pause does not stop the clock.' : ''}</p> : null}
      </div>
      {approved && <section ref={reviewPanel} className="automation-review" role="status">
        <strong>{reviewDestination}</strong><p>{draftWhen(form)}{mote ? ' · ' + (form.thread ?? 'reuse') : ''}</p>
        {displayTitle && <p className="schedule-arrangement__message">Title · {displayTitle}</p>}
        <p className="continuous-progress-control__prompt">{form.prompt}{form.context && '\n\n' + form.context}</p>
      </section>}
      <div className={calendarEditor ? 'schedule-create-popover__footer' : 'schedule-create__fields'}>
        {mote ? <span>To · {mote.title}</span> : calendarEditor && exact ? <span title={exact.agentSessionId}>To · {discussion}</span> : null}
        <button type="submit" className={embedded ? "automation-button automation-button--primary automation-submit" : calendarEditor ? "agent-button primary-button" : "small-button"} disabled={locked || titleInvalid || !form.prompt.trim()}>{reviewDestination ? approved ? 'Create and enable' : 'Review arrangement' : 'Save arrangement'}</button>
      </div>
    </form>
    {!embedded ? <ScheduleOperationNotice operation={operation} /> : null}
  </>
  return <>{calendarEditor ? form.open && calendarEditor.active && <ScheduleCreatePopover anchor={anchor} onClose={() => update({ open: false })}>{contents}</ScheduleCreatePopover>
    : <details className="continuous-progress-control__details schedule-create" data-embedded={embedded || undefined} open={embedded || form.open} onToggle={event => {
    event.stopPropagation()
    if (embedded) return
    if (event.currentTarget.open !== form.open) {
      const fresh = resolveAutomationPreferences(useAppStore.getState().config?.automation)
      const pristine = !form.prompt.trim() && !operation.pending && isUntouched(form)
      const patch = { open: event.currentTarget.open,
        ...(event.currentTarget.open && pristine ? { target,
          timezone: automationCalendarTimezone(fresh), checkIn: false, checkInPolicy: automationCheckInPolicy(fresh),
          ...(initialDate ? { date: initialDate } : {}) } : {}) }
      if (pristine) untouched.current = { ...form, ...patch }
      useLauncherState.getState().setScheduleDraft(draftKey, current => ({
        form: current?.form && current.form !== form ? { ...current.form, open: patch.open } : { ...form, ...patch }
      }))
    }
  }}>
    <summary>{embedded ? 'Scheduled message' : 'New arrangement'}</summary>
    {contents}
  </details>}{savedArrangement?.key === draftKey ? <div className="schedule-create__confirmation" role="status"><span>Arrangement saved.</span>{onShowSaved ? <button type="button" onClick={() => onShowSaved(savedArrangement.record)}>View arrangement</button> : null}</div> : null}</>
}

import { mintObjectId } from '@agentmux/core/object-id'
import { isAutomationTime } from '@agentmux/automation'
import { agentPromptInputId } from '@agentmux/core/prompt-condition'
import type { ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import { moteScheduleInputOperationId, scheduleDefinitionPrompt, validateScheduleRpcResult, type MoteWorkPublication, type ScheduleHistoryEntry } from '@agentmux/core/schedule-rpc'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { MoteAssignmentButton } from '@agentmux/client-ui/components/MoteAssignment'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { api } from '../lib/api'
import { deliveryLabel, turnLabel } from '../lib/mote-calendar-range'
import { useScheduleOperation } from '../lib/schedule-controller'
import { ScheduleOccurrenceRecovery, ScheduleOperationNotice } from './ScheduleOperationNotice'
import { ScheduleResultPanel } from './ScheduleResultPanel'
import { describeContinuousProgressDecision } from './ContinuousProgressPanel'

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const HeartbeatIcon = semanticIconComponent('object.heartbeat')
const ScheduleIcon = semanticIconComponent('object.schedule')
function scheduleTime(at: number, format: Intl.DateTimeFormat) {
  return isAutomationTime(at) ? <time dateTime={new Date(at).toISOString()}>{format.format(at)}</time> : 'Time unavailable'
}
export function scheduleRuleLabel(schedule: Pick<ContinuousProgressLoop, 'everyMs' | 'calendar' | 'afterMs'>): string {
  if (schedule.everyMs !== undefined) {
    if (schedule.everyMs === 86_400_000) return 'Every day'
    if (schedule.everyMs === 604_800_000) return 'Every week'
    return schedule.everyMs === 60_000 ? 'Every minute' : 'Every ' + schedule.everyMs / 60_000 + ' minutes'
  }
  if (!schedule.calendar) return 'One-shot countdown'
  const rule = schedule.calendar
  const cadence = rule.kind === 'once' ? rule.date : rule.kind === 'daily' ? 'Every day' : rule.kind === 'weekly'
    ? 'Every ' + weekdays[rule.weekday! - 1] : rule.kind === 'monthly' ? 'Every month, day ' + rule.day : 'Every year, ' + rule.month + '/' + rule.day
  return cadence + ' at ' + rule.time + ' · ' + rule.timezone
}
export function scheduleStateLabel(schedule: ContinuousProgressLoop, now: number): string {
  return schedule.lastOutcome === 'unknown' ? 'Delivery unconfirmed' : schedule.status === 'stopped' ? 'Ended'
    : schedule.status === 'paused' ? 'Paused' : isAutomationTime(schedule.nextCheckAt) && schedule.nextCheckAt <= now ? 'Due' : 'Active'
}
export function scheduleDisplayTitle(schedule: ContinuousProgressLoop, at = schedule.nextCheckAt, original?: string): string {
  return schedule.subscription?.definition.title ?? (original ?? scheduleDefinitionPrompt(schedule, at)).trim().split('\n')[0]!
}
export function scheduleCalendarLabel(schedule: ContinuousProgressLoop, heartbeat = false, at = schedule.nextCheckAt, original?: string): string {
  if (heartbeat) return 'Mote heartbeat'
  const headline = scheduleDisplayTitle(schedule, at, original)
  return headline.match(/^(.{2,16}?)(?:：|:\s)/u)?.[1]?.trim() || headline
}
export function MotePublishedAssignment({ schedule, publication = schedule.lastMotePublication }: {
  schedule: ContinuousProgressLoop; publication?: MoteWorkPublication
}) {
  const work = schedule.moteWork
  if (!work || work.kind === 'internal' || !publication) return null
  const address = { conversationId: publication.conversationId, messageId: publication.messageId, read: api.moteGroup.call }
  return <MoteAssignmentButton target={work.kind === 'direct'
    ? { kind: 'direct', mote: work.mote, ...address } : { kind: 'group', ...address }} />
}

type ThreadReading = { key: string; busy?: boolean; entry?: ScheduleHistoryEntry | undefined; issue?: string }

function useThreadOccurrence(schedule: ContinuousProgressLoop) {
  const { loopId, hostId, nextCheckAt: at, pendingCompletion: pending } = schedule
  const [reading, setReading] = useState<ThreadReading>()
  if (!pending || schedule.moteWork?.kind !== 'internal' && !schedule.threadSpace) return
  const { operationId } = pending
  const key = JSON.stringify([hostId, loopId, at, operationId])
  const current = reading?.key === key ? reading : undefined
  async function check() {
    const prior = current?.entry
    const request = { key, busy: true, entry: prior }
    setReading(request)
    const finish = (result: ThreadReading) => setReading(previous => previous === request ? result : previous)
    try {
      const target = { operationId }
      const { schedule: original } = validateScheduleRpcResult('schedule.inspect', await api.schedule.inspect(target), target)
      const publication = original?.lastMotePublication?.operationId === operationId ? original.lastMotePublication : undefined
      if (original && (original.hostId !== hostId || original.loopId !== loopId ||
          original.pendingCompletion?.operationId === operationId && original.nextCheckAt !== at ||
          publication && publication.occurrenceAt !== at)) {
        finish({ key, entry: prior, issue: 'The original operation and due time could not be verified. Check the original arrangement.' })
        return
      }
      const query = { scheduleId: loopId, from: at, to: at + 1, limit: 1 }
      const page = validateScheduleRpcResult('schedule.history', await api.schedule.history(query), query)
      const inputId = moteScheduleInputOperationId(loopId, at)
      const entry = page.entries.find(item => item.occurrenceAt === at && item.operationId === inputId)
      if (!entry?.threadId || !entry.agentSessionId ||
          publication && (entry.threadId !== publication.conversationId || entry.agentSessionId !== publication.agentSessionId || entry.runId !== publication.runId) ||
          prior && (entry.threadId !== prior.threadId || entry.agentSessionId !== prior.agentSessionId || entry.runId !== prior.runId)) {
        finish({ key, entry: prior, issue: 'The original input receipt is still unconfirmed. Check this occurrence again.' })
        return
      }
      const retained = prior?.execution !== undefined && entry.execution === undefined
        || prior !== undefined && entry.delivery === 'unconfirmed'
      finish({ key, entry: retained ? prior : entry,
        ...(retained || page.coverage === 'unconfirmed' ? { issue: 'Some history is unavailable. Check again for updates.' } : {}) })
    } catch (error) {
      finish({ key, entry: prior, issue: presentError(error) })
    }
  }
  return { ...current, operationId, check }
}

export function ScheduleArrangementRow({ schedule, timezone, now, onReceipt, discussion, onOpenDiscussion, quickActions = false, calendarSummary = false, heartbeat = false }: {
  schedule: ContinuousProgressLoop; timezone: string; now: number; calendarSummary?: boolean; heartbeat?: boolean
  onReceipt(schedule: ContinuousProgressLoop): void; discussion?: string | undefined
  onOpenDiscussion?: (schedule: ContinuousProgressLoop, occurrence?: Pick<ScheduleHistoryEntry, 'agentSessionId'>) => void
  quickActions?: boolean
}) {
  const operation = useScheduleOperation('schedule-operation:' + JSON.stringify([schedule.hostId, schedule.loopId]), onReceipt)
  const [inspection, setInspection] = useState<string>()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const formats = useMemo(() => ({
    short: new Intl.DateTimeFormat(undefined, { timeZone: timezone, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
    full: new Intl.DateTimeFormat(undefined, { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' })
  }), [timezone])
  const prompt = scheduleDefinitionPrompt(schedule)
  const at = schedule.nextCheckAt
  const work = schedule.moteWork
  const occurrence = useThreadOccurrence(schedule)
  const entry = occurrence?.entry
  const thread = work?.kind === 'internal' && !occurrence ? schedule.lastMotePublication : undefined
  const date = scheduleTime(at, formats.short)
  const phase = entry ? deliveryLabel(entry.delivery) : scheduleStateLabel(schedule, now)
  const unconfirmed = entry ? entry.delivery === 'unconfirmed' : schedule.lastOutcome === 'unknown'
  const nextLabel = phase === 'Active' ? 'Next planned' : phase === 'Due' ? 'Due since' : 'Original due'
  const Icon = heartbeat ? HeartbeatIcon : ScheduleIcon
  const remaining = Math.ceil((schedule.nextCheckAt - now) / 1000)
  const relative = !isAutomationTime(at) ? 'Time unavailable' : remaining <= 0 ? 'Due' : remaining < 60 ? remaining + 's left' : remaining < 3600 ? Math.ceil(remaining / 60) + 'm left' : Math.ceil(remaining / 3600) + 'h left'
  const cadence = schedule.afterMs === undefined ? scheduleRuleLabel(schedule).split(' · ')[0] : 'Countdown' + (phase === 'Active' ? ' · ' + relative : '')
  const mutate = (action: 'pause' | 'resume' | 'cancel') => void operation.perform({ action,
    params: { scheduleId: schedule.loopId, expectedRevision: schedule.revision!, operationId: mintObjectId() } })
  async function inspectSaved() {
    try {
      const result = await api.schedule.inspect({ scheduleId: schedule.loopId })
      if (!alive.current) return
      if (!result.schedule || result.schedule.loopId !== schedule.loopId) { setInspection('The original arrangement is unconfirmed. Its record is kept.'); return }
      onReceipt(result.schedule); setInspection('Original arrangement checked. Input acceptance and completed work are separate.')
    } catch (error) { if (alive.current) setInspection(error instanceof Error ? error.message : String(error)) }
  }
  return <li className="schedule-arrangement" data-compact={quickActions || undefined} data-calendar-summary={calendarSummary || undefined} data-heartbeat={heartbeat || undefined} data-schedule-id={schedule.loopId}>
    <div className="schedule-arrangement__overview">
      {!calendarSummary ? <>
        {quickActions ? <p className="schedule-arrangement__message">{prompt.split('\n')[0]}</p> : null}
        <div className="schedule-arrangement__when">{date}<span className={quickActions ? 'automation-state' : undefined} data-state={unconfirmed ? 'unconfirmed' : schedule.status}>{phase}</span></div>
        {!quickActions ? <p className="schedule-arrangement__message">{prompt.split('\n')[0]}</p> : null}
      </> : <div className="schedule-arrangement__heading">
        <span className="schedule-arrangement__mark"><Icon size={14} aria-hidden /></span>
        <p className="schedule-arrangement__message" title={scheduleDisplayTitle(schedule)}>{scheduleCalendarLabel(schedule, heartbeat)}</p>
        <span className="schedule-arrangement__cadence" title={scheduleRuleLabel(schedule)}>{cadence}</span>
      </div>}
      {!calendarSummary ? <div className="schedule-arrangement__caption"><span>{schedule.calendar || schedule.everyMs !== undefined ? scheduleRuleLabel(schedule) : 'Countdown' + (schedule.status === 'active' && schedule.lastOutcome !== 'unknown' ? ' · ' + relative : '')}</span>
        {discussion ? <span>{discussion}</span> : null}</div> : null}
      {calendarSummary ? <>
        {discussion || phase !== 'Active' && phase !== 'Due' ? <div className="schedule-arrangement__calendar-context">
          {discussion ? <span title={discussion}>{discussion}</span> : null}
          {phase !== 'Active' && phase !== 'Due' ? <span className="schedule-arrangement__state">{phase}</span> : null}
        </div> : null}
        <dl className="schedule-arrangement__times">
          {!occurrence && <div><dt>{work && work.kind !== 'internal' ? 'Last assignment published' : 'Last input accepted'}</dt><dd>{schedule.lastOccurrenceAt === undefined ? '—' : scheduleTime(schedule.lastOccurrenceAt, formats.short)}</dd></div>}
          {occurrence || schedule.status !== 'stopped' ? <div><dt>{nextLabel}</dt><dd>{date}</dd></div> : null}
        </dl>
      </> : null}
      {quickActions && schedule.status !== 'stopped' ? <button type="button" className="automation-button schedule-arrangement__toggle" disabled={operation.busy || !!operation.pending || schedule.revision === undefined} onClick={() => mutate(schedule.status === 'active' ? 'pause' : 'resume')}>{schedule.status === 'active' ? 'Pause' : 'Resume'}</button> : null}
    </div>
    {work && work.kind !== 'internal' && schedule.lastMotePublication ? <div className="calendar-schedules__actions"><MotePublishedAssignment schedule={schedule} /></div> : null}
    {schedule.lastOutcome === 'skipped' ? <p className="schedule-arrangement__outcome">Last attempt skipped</p> : null}
    <details className="schedule-arrangement__details" onToggle={event => setDetailsOpen(event.currentTarget.open)}>
      <summary>Details and controls</summary>
      {occurrence && <section className="schedule-result-panel" aria-label="Original Thread occurrence">
        <strong>Original due · {scheduleTime(at, formats.full)}</strong>
        <p role="status">{entry ? `${deliveryLabel(entry.delivery)} · ${turnLabel(entry.nativeResult.state) ?? 'Agent turn unconfirmed'}`
          : 'Check the input receipt without resending the message.'}</p>
        <dl className="schedule-arrangement__identity">
          <dt>Operation</dt><dd>{occurrence.operationId}</dd>
          {entry && <>
            <dt>Input ID</dt><dd>{entry.operationId}</dd>
            <dt>Thread</dt><dd>{entry.threadId}</dd>
            <dt>Session</dt><dd>{entry.agentSessionId}</dd>
            <dt>Run</dt><dd>{entry.runId}</dd>
          </>}
        </dl>
        {occurrence.issue && <p role="status">{occurrence.issue}</p>}
        <div className="calendar-schedules__actions">
          <Button type="button" disabled={occurrence.busy} onClick={() => void occurrence.check()}>
            {occurrence.busy ? 'Checking receipt…' : 'Check original occurrence'}
          </Button>
          {work?.kind === 'internal' && entry && onOpenDiscussion &&
            <Button type="button" onClick={() => onOpenDiscussion(schedule, entry)}>Open original Thread</Button>}
        </div>
      </section>}
      {schedule.subscription && entry?.agentSessionId && <ScheduleResultPanel open={detailsOpen} timezone={timezone}
        agent={entry.agentSessionId} reference={{ scheduleId: schedule.loopId, occurrenceAt: entry.occurrenceAt, inputOperationId: entry.operationId }} />}
      {schedule.subscription && thread ? <ScheduleResultPanel open={detailsOpen} timezone={timezone}
        agent={thread.agentSessionId ?? 'Original Thread'} reference={{ scheduleId: schedule.loopId,
          occurrenceAt: thread.occurrenceAt, inputOperationId: thread.messageId }} /> : null}
      {schedule.subscription && !occurrence && schedule.lastInputRef ? <ScheduleResultPanel open={detailsOpen} timezone={timezone}
        agent={discussion ?? schedule.agentSessionId} reference={{ scheduleId: schedule.loopId,
        occurrenceAt: schedule.lastInputRef.futureIntent.occurrenceAt, inputOperationId: agentPromptInputId(schedule.lastInputRef.inputKey) }} /> : null}
      {calendarSummary || quickActions || prompt.includes('\n') ? <p className="calendar-schedules__context">{prompt}</p> : null}
      {occurrence && schedule.status !== 'active' && <p>{schedule.status === 'stopped' ? 'Arrangement stopped' : 'Arrangement paused'}</p>}
      {(!occurrence || calendarSummary) && <p>{scheduleRuleLabel(schedule)}</p>}
      {!occurrence && (!calendarSummary || schedule.status === 'stopped') ? <p>{schedule.status === 'active' ? 'Next due' : 'Original due'} · {scheduleTime(at, formats.full)}</p> : null}
      {schedule.checkIn ? <><p>Quiet follow-up · {schedule.checkIn.quiet.start}–{schedule.checkIn.quiet.end} quiet · at least {schedule.checkIn.silenceMs / 3600000}h silence · {schedule.checkIn.minIntervalMs / 3600000}h between attempts · {schedule.checkIn.dailyBudget} per local day</p>
        {schedule.checkInState?.unanswered ? <p>{schedule.lastOutcome === 'sent' ? 'Waiting for your next confirmed reply.' : 'Previous follow-up is unconfirmed. Reconcile its original operation.'}</p> : null}
        {schedule.checkInState?.budgetDate ? <p>{schedule.checkInState.budgetUsed} attempt used on {schedule.checkInState.budgetDate}.</p> : null}</> : null}
      {schedule.lastDecision ? <p className="calendar-schedules__notice">{describeContinuousProgressDecision(schedule.lastDecision)}</p> : null}
      <div className="calendar-schedules__actions">
        <Button type="button" onClick={() => void inspectSaved()}>Check original arrangement</Button>
        {onOpenDiscussion && (work?.kind !== 'internal' || thread) ? <Button type="button" onClick={() => onOpenDiscussion(schedule)}>{work?.kind === 'internal' ? 'Open original Thread' : 'Open original discussion'}</Button> : null}
        {schedule.status !== 'stopped' ? <>
          {!quickActions ? <Button type="button" disabled={operation.busy || !!operation.pending || schedule.revision === undefined}
            onClick={() => mutate(schedule.status === 'active' ? 'pause' : 'resume')}>{schedule.status === 'active' ? 'Pause arrangement' : 'Resume arrangement'}</Button> : null}
          {!heartbeat ? <Button type="button" disabled={operation.busy || !!operation.pending || schedule.revision === undefined}
            onClick={() => mutate('cancel')}>{schedule.subscription ? 'Cancel subscription' : 'Cancel arrangement'}</Button> : null}
        </> : null}
      </div>
      {inspection ? <p role="status">{inspection}</p> : null}
      <dl className="schedule-arrangement__identity">
        <dt>Arrangement</dt><dd>{schedule.loopId}</dd>
        {work?.kind === 'internal' && !occurrence && <><dt>Thread</dt><dd>{thread?.conversationId ?? 'Created on first run'}</dd></>}
        {work?.kind !== 'internal' && <><dt>Original Session</dt><dd>{schedule.agentSessionId}</dd>
          {schedule.targetAgentId && <><dt>Persistent Agent ID</dt><dd>{schedule.targetAgentId}</dd></>}</>}
      </dl>
    </details>
    <ScheduleOccurrenceRecovery record={schedule} timezone={timezone} accept={onReceipt} />
    <ScheduleOperationNotice operation={operation} />
  </li>
}

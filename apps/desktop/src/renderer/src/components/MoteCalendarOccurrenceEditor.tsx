import { useId, useLayoutEffect, useRef, useState } from 'react'
import { DateTime } from 'luxon'
import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import { isRegularScheduleOccurrence, scheduleOccurrenceTimeReserved } from '@agentmux/core/schedule-calendar'
import type { ScheduleOccurrenceChange } from '@agentmux/core/schedule-rpc'
import { useLauncherState } from '../lib/launcher-state'
import { scheduleOccurrenceDraftKey } from '../lib/schedule-draft'
import { useScheduleOperation } from '../lib/schedule-controller'
import { scheduleCalendarLabel } from './ScheduleArrangementRow'
import { ScheduleOperationNotice } from './ScheduleOperationNotice'

const CalendarTime = semanticIconComponent('object.schedule')
const Close = semanticIconComponent('action.close')
const inputFormat = "yyyy-MM-dd'T'HH:mm"

export function MoteCalendarOccurrenceEditor({ record, originalAt, timezone, now, accept, close, openSeries }: {
  record: ContinuousProgressLoop
  originalAt: number
  timezone: string
  now: number
  accept(record: ContinuousProgressLoop): void
  close(): void
  openSeries(): void
}) {
  const dateInput = useRef<HTMLInputElement>(null)
  const label = useId()
  const original = DateTime.fromMillis(originalAt, { zone: timezone })
  const edit = record.occurrenceOverrides?.entries.find(value => value.originalAt === originalAt)
  const currentAt = edit?.at ?? originalAt
  const draftKey = scheduleOccurrenceDraftKey(record)
  const pending = useLauncherState(state => state.drafts[draftKey]?.schedule?.pending)
  const pendingMove = pending?.action === 'editOccurrence' && pending.params.originalAt === originalAt &&
    pending.params.change.kind === 'move' ? pending.params.change.at : currentAt
  const [value, setValue] = useState(() => DateTime.fromMillis(pendingMove, { zone: timezone }).toFormat(inputFormat))
  const [offset, setOffset] = useState<number | undefined>(() => DateTime.fromMillis(pendingMove, { zone: timezone }).offset)
  const [notice, setNotice] = useState<string>()
  const operation = useScheduleOperation(draftKey, accept, (saved, request) => {
    if (request.action !== 'editOccurrence') return
    if (request.params.originalAt !== originalAt) {
      setNotice('Original edit confirmed. The current arrangement is shown.')
      return
    }
    const { change } = request.params
    const currentEdit = saved.occurrenceOverrides?.entries.find(value => value.originalAt === originalAt)
    const at = currentEdit ? currentEdit.at : originalAt
    const stamped = DateTime.fromMillis(at ?? originalAt, { zone: timezone })
    setValue(stamped.toFormat(inputFormat))
    setOffset(stamped.offset)
    const requestedAt = change.kind === 'move' ? change.at : change.kind === 'skip' ? null : originalAt
    const when = stamped.toFormat('ccc, LLL d · HH:mm')
    setNotice(at !== requestedAt ? (at === null ? 'Original edit confirmed. This occurrence is currently skipped.'
      : 'Original edit confirmed. Current time is ' + when)
      : change.kind === 'skip' ? 'This occurrence will be skipped.'
        : change.kind === 'restore' ? 'Original time restored.' : 'Moved to ' + when)
  })

  useLayoutEffect(() => { dateInput.current?.focus() }, [])

  const local = DateTime.fromISO(value, { zone: timezone })
  const options = local.isValid && local.toFormat(inputFormat) === value
    ? local.getPossibleOffsets().sort((a, b) => a.toMillis() - b.toMillis()) : []
  const current = DateTime.fromMillis(currentAt, { zone: timezone })
  const chosen = options.find(time => time.offset === (offset ?? current.offset)) ?? options[0]
  const blocked = operation.busy || Boolean(operation.pending) || !record.revision || record.status === 'stopped' || currentAt <= now
  const changed = chosen && (value !== current.toFormat(inputFormat) || chosen.offset !== current.offset)
  const proposed = changed ? chosen.toMillis() : undefined
  const occupied = proposed !== undefined && (isRegularScheduleOccurrence(record, proposed) ||
    scheduleOccurrenceTimeReserved(record, originalAt, proposed))
  const canMove = proposed !== undefined && proposed > now && !occupied

  function save(change: ScheduleOccurrenceChange) {
    if (blocked || !record.revision) return
    setNotice(undefined)
    void operation.perform({ action: 'editOccurrence', params: {
      scheduleId: record.loopId, originalAt, expectedRevision: record.revision, operationId: crypto.randomUUID(), change
    } })
  }

  return <section className="mote-calendar__occurrence-editor" aria-labelledby={label} aria-busy={operation.busy}
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close() } }}>
    <header>
      <CalendarTime size={16} aria-hidden />
      <div><h5 id={label}>This occurrence</h5><p>{scheduleCalendarLabel(record, false, currentAt)}</p></div>
      <button type="button" className="mote-calendar__period-close" aria-label="Close occurrence editor" onClick={close}>
        <Close size={15} aria-hidden />
      </button>
    </header>
    <p className="mote-calendar__occurrence-origin">
      <span>Original time</span>
      <time dateTime={original.toISO()!}>{original.toFormat('ccc, LLL d · HH:mm')}</time>
      <span title={timezone}>{timezone}</span>
    </p>
    {record.calendar && record.calendar.timezone !== timezone ? <p className="mote-calendar__occurrence-origin">
      <span>Rule time</span><time dateTime={original.toISO()!}>{original.setZone(record.calendar.timezone).toFormat('ccc, LLL d · HH:mm')}</time>
      <span>{record.calendar.timezone}</span>
    </p> : null}
    <form onSubmit={event => { event.preventDefault(); if (chosen && canMove) save({ kind: 'move', at: chosen.toMillis() }) }}>
      <label>Move to<input ref={dateInput} aria-label="Move to" type="datetime-local" value={value} disabled={blocked}
        onChange={event => { setValue(event.currentTarget.value); setOffset(undefined) }} /></label>
      {options.length > 1 ? <label>Time offset<select value={chosen?.offset} disabled={blocked}
        onChange={event => setOffset(Number(event.currentTarget.value))}>
        {options.map(time => <option key={time.offset} value={time.offset}>{time.toFormat('HH:mm ZZ')}</option>)}
      </select></label> : null}
      {occupied ? <span role="status">This series already has an occurrence at that time.</span> : null}
      {value && !options.length ? <span role="status">Choose a local time that exists in {timezone}.</span> : null}
      <div className="mote-calendar__occurrence-actions">
        <Button type="submit" variant="primary" disabled={blocked || !canMove}>Save new time</Button>
        {edit?.at !== null ? <Button type="button" disabled={blocked} onClick={() => save({ kind: 'skip' })}>Skip once</Button> : null}
        {edit && edit.at !== originalAt && originalAt > now ? <Button type="button" disabled={blocked} onClick={() => save({ kind: 'restore' })}>Restore original time</Button> : null}
      </div>
    </form>
    {notice ? <p role="status" className="mote-calendar__occurrence-notice">{notice}</p> : null}
    <ScheduleOperationNotice operation={operation} timezone={timezone} />
    <button type="button" className="mote-calendar__reader-action" onClick={openSeries}>Manage series</button>
  </section>
}

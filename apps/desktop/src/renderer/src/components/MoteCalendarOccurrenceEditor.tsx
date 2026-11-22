import { useId, useLayoutEffect, useRef, useState } from 'react'
import { DateTime } from 'luxon'
import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import { isRegularScheduleOccurrence } from '@agentmux/core/schedule-calendar'
import type { ScheduleOccurrenceChange } from '@agentmux/core/schedule-rpc'
import { useScheduleOperation } from '../lib/schedule-controller'
import { scheduleCalendarLabel } from './ScheduleArrangementRow'
import { ScheduleOperationNotice } from './ScheduleOperationNotice'

const CalendarTime = semanticIconComponent('object.schedule')
const Close = semanticIconComponent('action.close')
const inputFormat = "yyyy-MM-dd'T'HH:mm"

export function MoteCalendarOccurrenceEditor({ record, originalAt, timezone, now, draftKey, accept, close, openSeries }: {
  record: ContinuousProgressLoop
  originalAt: number
  timezone: string
  now: number
  draftKey: string
  accept(record: ContinuousProgressLoop): void
  close(): void
  openSeries(): void
}) {
  const dateInput = useRef<HTMLInputElement>(null)
  const label = useId()
  const original = DateTime.fromMillis(originalAt, { zone: timezone })
  const edit = record.occurrenceOverrides?.entries.find(value => value.originalAt === originalAt)
  const currentAt = edit?.at ?? originalAt
  const [value, setValue] = useState(() => DateTime.fromMillis(currentAt, { zone: timezone }).toFormat(inputFormat))
  const [offset, setOffset] = useState<number>()
  const [notice, setNotice] = useState<string>()
  const operation = useScheduleOperation(draftKey, accept, (_saved, request) => {
    if (request.action !== 'editOccurrence') return
    const change = request.params.change
    setNotice(change.kind === 'skip' ? 'This occurrence will be skipped.'
      : change.kind === 'restore' ? 'Original time restored.'
      : 'Moved to ' + DateTime.fromMillis(change.at, { zone: timezone }).toFormat('ccc, LLL d · HH:mm'))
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
    record.occurrenceOverrides?.entries.some(item => item.originalAt !== originalAt && item.at === proposed))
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
      <div><h5 id={label}>This occurrence</h5><p>{scheduleCalendarLabel(record)}</p></div>
      <button type="button" className="mote-calendar__period-close" aria-label="Close occurrence editor" onClick={close}>
        <Close size={15} aria-hidden />
      </button>
    </header>
    <p className="mote-calendar__occurrence-origin">
      <span>Original time</span>
      <time dateTime={original.toISO()!}>{original.toFormat('ccc, LLL d · HH:mm')}</time>
      <span title={timezone}>{timezone}</span>
    </p>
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
        {edit && originalAt > now ? <Button type="button" disabled={blocked} onClick={() => save({ kind: 'restore' })}>Restore rule time</Button> : null}
      </div>
    </form>
    {notice ? <p role="status" className="mote-calendar__occurrence-notice">{notice}</p> : null}
    <ScheduleOperationNotice operation={operation} />
    <button type="button" className="mote-calendar__reader-action" onClick={openSeries}>Manage series</button>
  </section>
}

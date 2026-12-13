import { useLayoutEffect, useRef } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { DateTime } from 'luxon'
import type { ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import { scheduleOccurrenceDraftKey } from '../lib/schedule-draft'
import { useScheduleOperation } from '../lib/schedule-controller'

export function ScheduleOperationNotice({ operation, timezone, revealError }: {
  operation: ReturnType<typeof useScheduleOperation>; timezone?: string; revealError?: boolean
}) {
  const notice = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (revealError && operation.error && !operation.busy) notice.current?.scrollIntoView?.({ block: 'nearest' })
  }, [revealError, operation.error, operation.busy])
  const edit = operation.pending?.action === 'editOccurrence' ? operation.pending.params : operation.rejectedEdit
  const time = (at: number) => DateTime.fromMillis(at, { zone: timezone }).toFormat('ccc, LLL d · HH:mm ZZZZ')
  return operation.error || operation.pending ? <div ref={notice} className="calendar-schedules__notice" role="status" data-error={!!operation.error || undefined}>
    <p>{operation.error ?? 'The original operation is awaiting confirmation. Its request is kept.'}</p>
    {edit ? <p>Original time {time(edit.originalAt)}. {edit.change.kind === 'move' ? 'Move to ' + time(edit.change.at)
      : edit.change.kind === 'skip' ? 'Skip this occurrence' : 'Restore original time'}.</p>
      : operation.pending ? <p>Manual messages remain available. A retry uses the same request.</p> : null}
    {operation.pending ? <div className="calendar-schedules__actions">
      <Button type="button" disabled={operation.busy} onClick={() => void operation.inspect()}>Check original operation</Button>
      <Button type="button" disabled={operation.busy} onClick={() => operation.pending && void operation.perform(operation.pending)}>Retry original operation</Button>
    </div> : null}
  </div> : null
}


export function ScheduleOccurrenceRecovery({ record, timezone, accept }: {
  record: ContinuousProgressLoop; timezone: string; accept(record: ContinuousProgressLoop): void
}) {
  const operation = useScheduleOperation(scheduleOccurrenceDraftKey(record), accept, undefined, undefined, false)
  return <ScheduleOperationNotice operation={operation} timezone={timezone} />
}

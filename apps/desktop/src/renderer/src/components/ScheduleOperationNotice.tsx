import { useLayoutEffect, useRef, type ReactNode } from 'react'
import type { ScheduleParamsMap } from '@agentmux/core'
import { Button } from '@agentmux/client-ui/components/Button'
import { DateTime } from 'luxon'
import type { ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import { scheduleOccurrenceDraftKey, type ScheduleCreation } from '../lib/schedule-draft'
import { useScheduleOperation } from '../lib/schedule-controller'

export function PreviousScheduleRequests({ requests, operation, renderMessage }: {
  requests: readonly ScheduleCreation[] | undefined
  operation: ReturnType<typeof useScheduleOperation>
  renderMessage?: (request: ScheduleParamsMap['schedule.create']) => ReactNode
}) {
  if (!requests?.length) return null
  return <details className="continuous-progress-control__details" onToggle={event => event.stopPropagation()}>
    <summary>Previous requests · {requests.length}</summary>
    {requests.map(request => <div key={request.operationId} className="continuous-progress-control__detail-body">
      <code>{request.operationId}</code>
      {'definition' in request ? <p>{request.definition.scheduleId} · {request.definition.version}</p> : renderMessage?.(request)}
      <Button type="button" disabled={operation.busy} onClick={() => void operation.inspect(request)}>Check saved request</Button>
    </div>)}
  </details>
}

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

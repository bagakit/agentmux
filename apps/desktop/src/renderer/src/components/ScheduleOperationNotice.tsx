import { Button } from '@agentmux/client-ui/components/Button'
import { DateTime } from 'luxon'
import type { ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import { useLauncherState } from '../lib/launcher-state'
import { scheduleOccurrenceDraftKey } from '../lib/schedule-draft'
import { useScheduleOperation } from '../lib/schedule-controller'

export function ScheduleOperationNotice({ operation, timezone }: { operation: ReturnType<typeof useScheduleOperation>; timezone?: string }) {
  const edit = operation.pending?.action === 'editOccurrence' ? operation.pending.params : undefined
  const time = (at: number) => DateTime.fromMillis(at, { zone: timezone }).toFormat('ccc, LLL d · HH:mm ZZZZ')
  return operation.error || operation.pending ? <div className="calendar-schedules__notice" role="status">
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


function RecoverOccurrenceOperation({ keyForOperation, timezone, accept }: {
  keyForOperation: string; timezone: string; accept(record: ContinuousProgressLoop): void
}) {
  return <ScheduleOperationNotice operation={useScheduleOperation(keyForOperation, accept)} timezone={timezone} />
}

export function ScheduleOccurrenceRecovery({ record, timezone, accept }: {
  record: ContinuousProgressLoop; timezone: string; accept(record: ContinuousProgressLoop): void
}) {
  const key = scheduleOccurrenceDraftKey(record)
  const pending = useLauncherState(state => state.drafts[key]?.schedule?.pending)
  return pending?.action === 'editOccurrence' ? <RecoverOccurrenceOperation keyForOperation={key} timezone={timezone} accept={accept} /> : null
}

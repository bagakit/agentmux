import { useState } from 'react'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { Button } from '@agentmux/client-ui/components/Button'
import { useAppStore } from '../store'
import { locateScheduleDiscussion } from '../lib/mote-schedule-discussion'
import { useScheduleRecords } from '../lib/schedule-controller'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { scheduleDisplayTitle } from './ScheduleArrangementRow'

export function MoteScheduledThreads({ mote, onOpen }: {
  mote: MotePreferencesTarget; onOpen(location: WorkbenchProjectionSelection): boolean
}) {
  const [open, setOpen] = useState(false)
  const [issue, setIssue] = useState<string>()
  const { records, observed, readError } = useScheduleRecords({ mote }, open)
  const threads = records.filter(record => record.moteWork?.kind === 'internal' && record.lastMotePublication)
    .sort((a, b) => b.lastMotePublication!.occurrenceAt - a.lastMotePublication!.occurrenceAt)
  return <details className="mote-scheduled-threads" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Scheduled threads</summary>
    {open ? <div>
      {threads.length ? <ul>{threads.map(record => <li key={record.loopId}>
        <Button type="button" onClick={() => {
          const original = locateScheduleDiscussion(useAppStore.getState(), record)
          if (!original.location || !onOpen(original.location))
            setIssue(original.issue ?? 'The original Thread could not be opened. Its occurrence is kept.')
        }}>{scheduleDisplayTitle(record)}</Button>
      </li>)}</ul> : !readError ? <p role="status">{observed ? 'Threads appear here after a scheduled occurrence starts.' : 'Reading scheduled threads…'}</p> : null}
      {readError || issue ? <p role="status">{issue ?? readError}</p> : null}
    </div> : null}
  </details>
}

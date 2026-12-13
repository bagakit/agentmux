import { useMemo, useState } from 'react'
import { DateTime } from 'luxon'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { ScheduleListItem } from '@agentmux/client-ui/components/ScheduleListItem'
import { Button } from '@agentmux/client-ui/components/Button'
import { automationCalendarTimezone, resolveAutomationPreferences } from '../../../shared/automation-preferences'
import type { MoteWorkfaceScope } from '../lib/mote-workface'
import { useMoteScheduleRecords } from '../lib/mote-schedule-records'
import { useScheduleClock } from '../lib/schedule-clock'
import { useAppStore } from '../store'
import { scheduleStateLabel } from './ScheduleArrangementRow'

const Forward = semanticIconComponent('navigation.forward')
const Calendar = semanticIconComponent('object.schedule')

/** A bounded reading of the same arrangements shown in Calendar. */
export function MoteUpcoming({ scope, active, onOpenCalendar }: {
  scope: MoteWorkfaceScope; active: boolean; onOpenCalendar(scheduleId?: string): void
}) {
  const { source, target } = useMoteScheduleRecords(scope, active)
  const now = useScheduleClock(active)
  const [timezone] = useState(() => automationCalendarTimezone(resolveAutomationPreferences(useAppStore.getState().config?.automation)))
  const upcoming = useMemo(() => source.records.filter(record => record.status !== 'stopped')
    .sort((a, b) => a.nextCheckAt - b.nextCheckAt || a.loopId.localeCompare(b.loopId)).slice(0, 3), [source.records])
  return <section className="mote-upcoming" aria-label="Next arrangements">
    <div className="mote-details__section-actions">
      <button type="button" className="mote-details__navigation" aria-label={upcoming.length ? 'Coming up · Open Calendar' : 'Open Calendar'} onClick={() => onOpenCalendar()}>
        <span><Calendar size={15} aria-hidden />{upcoming.length ? 'Coming up' : 'Calendar'}{upcoming.length ? <small>{timezone}</small> : null}</span><Forward size={14} aria-hidden />
      </button>
    </div>
    {!target || source.error ? <div className="mote-details__issue" role="status">
      <span>{!target ? 'The current arrangement scope is unconfirmed.' : source.error} Last confirmed arrangements are kept.</span>
      {target ? <Button type="button" onClick={source.refresh}>Retry arrangements</Button> : null}
    </div> : null}
    {upcoming.length ? <ol className="mote-upcoming__list">{upcoming.map(record => {
      const date = DateTime.fromMillis(record.nextCheckAt, { zone: timezone })
      return <li key={record.loopId}><ScheduleListItem className="mote-upcoming__item" data-upcoming-id={record.loopId}
        onClick={() => onOpenCalendar(record.loopId)}
        when={<time className="mote-upcoming__date" dateTime={date.toISO()!}><b>{date.toFormat('dd')}</b><span>{date.toFormat('LLL')}</span></time>}
        heading={record.displayTitle ?? record.prompt.split('\n', 1)[0]}
        description={<>{date.toFormat('ccc · HH:mm')}<span> · {scheduleStateLabel(record, now)}</span></>} />
      </li>
    })}</ol> : target && !source.complete && !source.error ? <p role="status" className="mote-details__hint">Reading arrangements…</p> : null}
  </section>
}

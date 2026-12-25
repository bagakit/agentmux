import type { RefObject } from 'react'
import type { ScheduleCatalogEntry } from '@agentmux/core'
import { Button } from '@agentmux/client-ui/components/Button'
import type { ScheduleSubscriptionDraft } from '../lib/schedule-draft'
import { scheduleRuleLabel } from './ScheduleArrangementRow'
import { MoteScheduleThreadChoice } from './MoteScheduleThreadChoice'
import '../styles/mote-calendar-subscriptions.css'

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

export function subscriptionTiming(draft?: ScheduleSubscriptionDraft) {
  if (!draft || draft.cadence === 'default') return undefined
  const { cadence, clock, zone, weekday, minutes } = draft
  return cadence === 'every' ? { everyMs: Number(minutes) * 60_000 } : {
    calendar: { kind: cadence, time: clock, timezone: zone, ...(cadence === 'weekly' ? { weekday } : {}),
      policies: { gap: 'skip', fold: 'earlier', monthEnd: 'clamp', overdue: 'latest' } }
  }
}

export function SubscriptionOptions({ direct, entry, draft, locked, busy, canSubscribe, error, formRef, onChange, onSubmit }: {
  direct?: boolean; entry: ScheduleCatalogEntry; draft: ScheduleSubscriptionDraft; locked: boolean; busy: boolean; canSubscribe: boolean; error?: string | undefined
  formRef?: RefObject<HTMLFormElement | null>
  onChange(patch: Partial<ScheduleSubscriptionDraft>): void
  onSubmit(): void
}) {
  const { cadence, thread = 'reuse', weekday, clock, zone, minutes } = draft
  return <form ref={formRef} className="schedule-subscription-dialog__options" aria-label={`Customize ${entry.title}`}
    onSubmit={event => { event.preventDefault(); onSubmit() }}>
    {entry.source === 'official' ? <small className="schedule-subscription-dialog__version">Definition v{entry.reference.version}</small> : null}
    <fieldset disabled={locked}>
      <div className="schedule-subscription-dialog__fields">
        <label>Repeat
          <select aria-label="Repeat frequency" value={cadence} onChange={event => onChange({ cadence: event.currentTarget.value as typeof cadence })}>
            <option value="default">{scheduleRuleLabel(entry.defaultTiming)} (default)</option>
            <option value="daily">Daily at a set time</option><option value="weekly">Weekly at a set time</option>
            <option value="every">Fixed interval</option>
          </select>
        </label>
        {!direct && <MoteScheduleThreadChoice value={thread} onChange={thread => onChange({ thread })} />}
        {cadence === 'weekly' ? <label className="schedule-subscription-dialog__weekday">Day of week<select value={weekday}
          onChange={event => onChange({ weekday: Number(event.currentTarget.value) })}>
          {weekdays.map((day, index) => <option key={day} value={index + 1}>{day}</option>)}
        </select></label> : null}
        {cadence === 'every' ? <label>Interval (minutes)<input type="number" min="1" step="1" required value={minutes}
          onChange={event => onChange({ minutes: event.currentTarget.value })} /></label> : null}
        {cadence === 'daily' || cadence === 'weekly' ? <div className="schedule-subscription-dialog__time">
          <label>Time<input type="time" required value={clock} onChange={event => onChange({ clock: event.currentTarget.value })} /></label>
          <label>Time zone<input required value={zone} onChange={event => onChange({ zone: event.currentTarget.value })} /></label>
        </div> : null}
      </div>
    </fieldset>
    {error ? <p className="schedule-subscription-dialog__field-error" role="alert">{error}</p> : null}
    <Button type="submit" variant="primary" disabled={direct && !canSubscribe} aria-disabled={!canSubscribe || undefined} aria-busy={busy || undefined}>
      {busy ? 'Saving…' : 'Subscribe with these settings'}
    </Button>
  </form>
}

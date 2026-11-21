import type { MoteScheduleThreadPolicy } from '@agentmux/core/schedule-rpc'

export function MoteScheduleThreadChoice({ value, onChange, disabled }: {
  value: MoteScheduleThreadPolicy; onChange(value: MoteScheduleThreadPolicy): void; disabled?: boolean
}) {
  return <label>Thread<select aria-label="Schedule Thread" value={value} disabled={disabled}
    onChange={event => onChange(event.currentTarget.value as MoteScheduleThreadPolicy)}>
    <option value="reuse">Reuse this schedule’s Thread</option>
    <option value="per-occurrence">New Thread for each occurrence</option>
  </select></label>
}

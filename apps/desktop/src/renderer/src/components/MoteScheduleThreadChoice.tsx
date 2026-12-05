import type { MoteScheduleThreadPolicy } from '@agentmux/core/schedule-rpc'

import { threadLabels } from '../lib/mote-automation'

export function MoteScheduleThreadChoice({ value, onChange, disabled }: {
  value: MoteScheduleThreadPolicy; onChange(value: MoteScheduleThreadPolicy): void; disabled?: boolean
}) {
  return <label>Thread<select aria-label="Schedule Thread" value={value} disabled={disabled}
    onChange={event => onChange(event.currentTarget.value as MoteScheduleThreadPolicy)}>
    <option value="reuse">{threadLabels.reuse}</option>
    <option value="shared">{threadLabels.shared}</option>
    <option value="per-occurrence">{threadLabels['per-occurrence']}</option>
  </select></label>
}

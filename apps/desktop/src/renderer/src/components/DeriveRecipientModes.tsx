import type { AgentDeriveTargetKind } from '@agentmux/core/agent-derived-actions'

const labels = { 'new-agent': 'New Agent', 'existing-agent': 'Existing Agent', mote: 'Mote' }

export function DeriveRecipientModes({ targets, selected, disabled, onChange }: {
  targets: readonly AgentDeriveTargetKind[]; selected: AgentDeriveTargetKind; disabled: boolean
  onChange(target: AgentDeriveTargetKind): void
}) {
  return <div className="derive-recipient__modes" role="group" aria-label="Recipient">
    {targets.map(target => <button type="button" key={target} data-derive-target={target} disabled={disabled}
      aria-pressed={selected === target} onClick={() => onChange(target)}>{labels[target]}</button>)}
  </div>
}

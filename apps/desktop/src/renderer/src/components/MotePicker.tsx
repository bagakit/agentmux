import type { ReactNode } from 'react'
import { moteArchiveIssue, type ScratchTopicSnapshot } from '@agentmux/host/mote-model'
import { SelectionField } from './SelectionField'

export type MotePickerChoice = {
  value: string
  label: string
  topic: ScratchTopicSnapshot | undefined
  location: string | undefined
  device: string | undefined
  icon: ReactNode
}

/** The caller provides eligible original Motes and placement facts. This field owns their presentation. */
export function MotePicker({ id, label = 'Mote', choices, value, disabled, menuBoundary, onValueChange }: {
  id?: string
  label?: string
  choices: readonly MotePickerChoice[]
  value: string | null
  disabled: boolean
  menuBoundary: (trigger: HTMLButtonElement) => HTMLElement | null
  onValueChange(value: string): void
}) {
  return <SelectionField id={id} label={label} value={value} disabled={disabled} onValueChange={onValueChange}
    appearance="identity" searchable menuBoundary={menuBoundary}
    placeholder="Choose an existing Mote" searchPlaceholder="Find a Mote…"
    emptyMessage={choices.length ? 'No Motes match your search.' : 'No existing Motes are available here.'}
    missingOptionLabel="Selected destination unavailable"
    missingOptionDescription="The original resource choice is retained. Choose another destination or return after its observation recovers."
    options={choices.map(({ value, label, topic, location, device, icon }) => ({
      value, label, icon, description: [
        moteArchiveIssue(topic) ? 'Archive status unconfirmed' : (topic?.motePersonalityIssue || topic?.readError) ? 'Some Mote details unavailable' : undefined,
        device, location ?? topic?.summary?.trim(),
      ].filter(Boolean).join(' · '),
    }))} />
}

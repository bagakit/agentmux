import { useId, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Switch } from '@agentmux/client-ui/input'
import { OUTPUT_WINDOW_MS } from '@agentmux/core/output-throughput'
import { configValuesEqual } from '../../../../shared/config-edit'
import {
  AGENT_OBSERVATION_METRICS, isSessionObservationScope, resolveAgentObservationMetric,
  type AgentObservationPreferences, type AgentObservationScope
} from '../../../../shared/toolkit-preferences'
import { originalSessionNameMetadata } from '../../lib/session-name-metadata'
import { agentDisplayName } from '../../lib/workbench-tabs'
import { useAppStore } from '../../store'
import { LiquidSelectionSurface } from '../LiquidSelectionSurface'
import { SelectionField, type SelectionOption } from '../SelectionField'
import { useSettingDraftRecord } from './use-setting-draft'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'

const AgentIcon = semanticIconComponent('toolkit.agent')
const readings = {
  fleet: { label: 'Fleet', detail: `Output tokens per second over the last ${OUTPUT_WINDOW_MS / 60_000} minutes, including idle time.` },
  session: { label: 'Session', detail: 'Estimates active speed between native output reports, excluding confirmed tool waits.' },
  decode: { label: 'Decode', detail: 'Estimates the first response of the last completed turn. Requires matching token counts and first-token timing.' }
}

function scopeKey(scope: AgentObservationScope) {
  if (scope.kind === 'session') return JSON.stringify([scope.kind, scope.hostId, scope.agentSessionId])
  if (scope.kind === 'executor') return JSON.stringify([scope.kind, scope.executorId])
  return scope.kind
}

// Snapshot only on entry and disclosure. A retained editor must not subscribe to Agent output.
function scopeChoices() {
  const { config, sessions, agentNames, sessionNameMetadata } = useAppStore.getState()
  const choices = new Map<string, SelectionOption & { scope: AgentObservationScope }>()
  function add(scope: AgentObservationScope, label: string, description: string, group?: SelectionOption['group']) {
    const value = scopeKey(scope)
    choices.set(value, { value, scope, label, description, ...(group && { group }) })
  }
  add({ kind: 'machine' }, 'This machine', 'All measurable Executors on this machine, including those outside AgentMux.')
  add({ kind: 'agentmux' }, 'All AgentMux hosts', 'AgentMux sessions across all hosts.')
  add({ kind: 'focus' }, 'Follow focused Agent', 'Follows the focused Agent session. Without one, the reading shows —.')
  for (const [executorId, executor] of Object.entries(config?.executors ?? {})) {
    add({ kind: 'executor', executorId }, executor.label, executorId + ' · All AgentMux hosts', { id: 'executor', label: 'Executors' })
  }
  const hosts = new Map(config?.hosts.map(host => [host.id, host.label]))
  for (const session of sessions) {
    if (session.kind !== 'agent' || session.hostId !== session.control.hostId || !hosts.has(session.hostId)) continue
    const { hostId, agentSessionId } = session.control
    const scope = { kind: 'session', hostId, agentSessionId } as const
    if (choices.has(scopeKey(scope))) continue
    const label = agentDisplayName({ userName: agentNames[session.id],
      promptTitle: originalSessionNameMetadata(sessionNameMetadata, session.control)?.promptTitle,
      fallbackLabel: session.label, providerLabel: session.providerId })
    add(scope, label, `${hosts.get(hostId)} · ${hostId} / ${agentSessionId}`, { id: 'session', label: 'Pin a session' })
  }
  return choices
}

function ScopePicker({ scope, onChange }: { scope: AgentObservationScope; onChange(scope: AgentObservationScope): void }) {
  const [choices, setChoices] = useState(scopeChoices)
  const key = scopeKey(scope), selected = choices.get(key)
  const address = scope.kind === 'session' ? `${scope.hostId} / ${scope.agentSessionId}` : scope.kind === 'executor' ? scope.executorId : ''
  return <fieldset className="toolkit-settings__layout">
    <legend>Observation scope</legend>
    <SelectionField label="Observation scope" searchable searchPlaceholder="Search by Executor, Agent, host or ID…"
      value={key} options={[...choices.values()]} missingOptionLabel="Saved target unavailable"
      missingOptionDescription={address} onOpenChange={open => { if (open) setChoices(scopeChoices()) }}
      onValueChange={value => { const choice = choices.get(value); if (choice) onChange(choice.scope) }} />
    <p className="settings-hint">{selected?.description ?? `${address} · The saved target is kept. Its reading stays unavailable until it returns.`}</p>
  </fieldset>
}

export function BuiltinAgentObservationSettings({ preferences, active, onSave, titleInHeader }: {
  preferences: AgentObservationPreferences
  active: boolean
  titleInHeader?: boolean
  onSave(value: AgentObservationPreferences, expected: AgentObservationPreferences): Promise<void>
}) {
  const id = useId()
  const draft = useSettingDraftRecord(preferences, configValuesEqual)
  const save = useSettingsSave()
  const { enabled, scope, metric } = draft.value
  const reading = readings[resolveAgentObservationMetric(draft.value)]
  async function submit() {
    const input = draft.beginSave()
    input.finish(await save.run(() => onSave(input.value, input.expected)))
  }
  return <div className="settings-pane-stack toolkit-settings">
    <section className="toolkit-settings__tool" aria-label="Agent observation">
      <div className="toolkit-settings__identity">
        <span className="toolkit-settings__icon"><AgentIcon size={24} strokeWidth={1.5} /></span>
        <div><span className="toolkit-settings__eyebrow">Built-in toolkit</span>{titleInHeader ? null : <h3>Agent observation</h3>}
          <p>Track output speed in tokens per second. Open the chart to check source coverage.</p></div>
      </div>
      <div className="toolkit-settings__preview" aria-label="Agent observation status bar preview">
        <span>Workspace · Settings</span><span className="toolkit-settings__preview-tool" data-enabled={enabled}><AgentIcon size={15} />{reading.label} —</span>
      </div>
      <label className="toolkit-settings__toggle">
        <span><strong>Show Agent observation</strong><small>Keep the reading in the status bar. Hiding it preserves your preferences.</small></span>
        <Switch checked={enabled} onChange={event => draft.setField('enabled', event.currentTarget.checked)} />
      </label>
      {active && <ScopePicker scope={scope} onChange={value => draft.setField('scope', value)} />}
      {isSessionObservationScope(scope) && <fieldset className="toolkit-settings__layout">
        <legend>Status bar reading</legend>
        <div className="toolkit-settings__choices">
          <LiquidSelectionSurface selected={metric} active={active} targetAttribute="data-settings-target" />
          {AGENT_OBSERVATION_METRICS.map(value => <label key={value} data-settings-target={value} data-selected={metric === value}>
            <input type="radio" name={id} value={value} checked={metric === value} onChange={() => draft.setField('metric', value)} />
            {readings[value].label}
          </label>)}
        </div>
      </fieldset>}
      <p className="toolkit-settings__locked"><span><strong>{reading.label}</strong> · {reading.detail} Unavailable readings show —.</span></p>
    </section>
    <SettingsSaveBar save={save} dirty={draft.dirty} resolution={draft} label="Save toolkit" onSave={() => void submit()} />
  </div>
}

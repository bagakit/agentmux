import { NativeSelect, Switch } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useId } from 'react'
import { PERFORMANCE_STATUS_BAR_IDS, PERFORMANCE_STATUS_METRICS, type PerformancePreferences } from '../../../../shared/toolkit-preferences'
import { configValuesEqual } from '../../../../shared/config-edit'
import { useSettingDraftRecord } from './use-setting-draft'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'
import { LiquidSelectionSurface } from '../LiquidSelectionSurface'
import { api } from '../../lib/api'
import { usePerformanceObservation } from '../../lib/use-performance-observation'

const ThemeObjectPerformanceIcon = semanticIconComponent('object.performance')
const ThemeStatusLockedIcon = semanticIconComponent('status.locked')


export function BuiltinPerformanceSettings({ performance, active, onSave, titleInHeader }: {
  performance: PerformancePreferences
  active: boolean
  titleInHeader?: boolean
  onSave(performance: PerformancePreferences, expected: PerformancePreferences): Promise<void>
}) {
  const id = useId()
  const draft = useSettingDraftRecord(performance, configValuesEqual)
  const save = useSettingsSave()
  const showNetwork = Boolean(draft.value.statusMetrics?.download || draft.value.statusMetrics?.upload)
  const { snapshot, error } = usePerformanceObservation(api.toolkit, active && showNetwork)
  const interfaces = snapshot?.observation?.diagnostics.data?.host?.network.data?.interfaces ?? []
  const network = draft.value.networkInterface ?? ''
  async function submit() {
    const submitted = draft.beginSave()
    const committed = await save.run(() => onSave(submitted.value, submitted.expected))
    submitted.finish(committed)
  }
  return <div className="settings-pane-stack toolkit-settings">
    <section className="toolkit-settings__tool" aria-label="Performance tool">
      <div className="toolkit-settings__identity">
        <span className="toolkit-settings__icon"><ThemeObjectPerformanceIcon size={24} strokeWidth={1.5} /></span>
        <div><span className="toolkit-settings__eyebrow">Built-in toolkit</span>{titleInHeader ? null : <h3>Performance</h3>}<p>A clear view of AgentMux and your agents’ resource use.</p></div>
      </div>
      <div className="toolkit-settings__preview" aria-label="Status bar preview">
        <span>Workspace · Settings</span><span className="toolkit-settings__preview-tool" data-enabled={draft.value.enabled}>
          <ThemeObjectPerformanceIcon size={15} />{draft.value.statusBar === 'label' && <span>Performance</span>}
        </span>
      </div>
      <label className="toolkit-settings__toggle">
        <span><strong>Show Performance</strong><small>Observes while the tool or its selected status bar metrics are visible.</small></span>
        <Switch checked={draft.value.enabled} onChange={event => draft.setField('enabled', event.target.checked)} />
      </label>
      <fieldset className="toolkit-settings__layout"><legend>Status bar appearance</legend>
        <div className="toolkit-settings__choices">
          <LiquidSelectionSurface selected={draft.value.statusBar} active={active} targetAttribute="data-settings-target" />
          {PERFORMANCE_STATUS_BAR_IDS.map(value => <label key={value} data-settings-target={value} data-selected={draft.value.statusBar === value}>
            <input type="radio" name={`${id}-layout`} value={value} checked={draft.value.statusBar === value} onChange={() => draft.setField('statusBar', value)} />
            <ThemeObjectPerformanceIcon size={16} />{value === 'icon' ? 'Icon' : 'Icon and name'}
          </label>)}
        </div>
      </fieldset>
      <fieldset className="toolkit-settings__layout">
        <legend>Metrics next to the icon</legend>
        <div className="toolkit-settings__metrics">
          {PERFORMANCE_STATUS_METRICS.map(({ id: metric, label }) => <label key={metric}>
            <input type="checkbox" checked={draft.value.statusMetrics?.[metric] ?? false}
              onChange={event => draft.setField('statusMetrics', { ...draft.value.statusMetrics, [metric]: event.currentTarget.checked })} />
            {label}
          </label>)}
        </div>
        {showNetwork ? <label className="toolkit-settings__network">Network interface
          <NativeSelect value={network} onChange={event => draft.setField('networkInterface', event.currentTarget.value)}>
            <option value="">Select an interface</option>
            {network && !interfaces.some(item => item.name === network) ? <option value={network}>{network} · unavailable</option> : null}
            {interfaces.map(item => <option value={item.name} key={item.linkId}>{item.name}</option>)}
          </NativeSelect>
          {error || !interfaces.length ? <small>{error ?? snapshot?.observation?.diagnostics.data?.host?.network.unavailable ?? 'Waiting for network interfaces…'}</small> : null}
        </label> : null}
      </fieldset>
      <p className="toolkit-settings__locked"><ThemeStatusLockedIcon size={13} /><span>Official, read-only script. Uses the same public CLI queries available to you.</span></p>
    </section>
    <p className="settings-hint">Turning this off hides the entry and prevents new Performance observations. It does not stop your agents.</p>
    <SettingsSaveBar save={save} dirty={draft.dirty} resolution={draft} label="Save toolkit" onSave={() => void submit()} />
  </div>
}

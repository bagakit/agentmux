import { NativeSelect, Switch } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useId } from 'react'
import { PERFORMANCE_STATUS_BAR_IDS, PERFORMANCE_STATUS_METRICS, type PerformancePreferences, type PerformanceStatusMetric } from '../../../../shared/toolkit-preferences'
import { configValuesEqual } from '../../../../shared/config-edit'
import { useSettingDraftRecord } from './use-setting-draft'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'
import { LiquidSelectionSurface } from '../LiquidSelectionSurface'
import { api } from '../../lib/api'
import { usePerformanceObservation } from '../../lib/use-performance-observation'
import { performanceStatusMetrics } from '../performance/performance-status-metrics'
import { ToolkitSettingsPreview } from './ToolkitSettingsPreview'

const ThemeObjectPerformanceIcon = semanticIconComponent('object.performance')
const ThemeStatusLockedIcon = semanticIconComponent('status.locked')
const metricGroups: { title: string; hint: string; ids: PerformanceStatusMetric[] }[] = [
  { title: 'This machine', hint: 'Percentage of total capacity', ids: ['cpu', 'memory'] },
  { title: 'Resident memory', hint: 'Runs include child processes', ids: ['appMemory', 'runMemory'] },
  { title: 'Storage and network', hint: 'Free space and transfer rates', ids: ['disk', 'download', 'upload'] }
]

export function BuiltinPerformanceSettings({ performance, active, onSave }: {
  performance: PerformancePreferences
  active: boolean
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
    <section className="toolkit-settings__tool toolkit-settings__monitor" aria-label="Performance tool">
      <ToolkitSettingsPreview enabled={draft.value.enabled} label="Performance" icon={<ThemeObjectPerformanceIcon size={18} />}
        showName={draft.value.statusBar === 'label'} metrics={performanceStatusMetrics(draft.value)} />
      <label className="toolkit-settings__toggle">
        <span><strong>Show Performance</strong><small>{draft.value.enabled
          ? 'Collects readings while the panel or metrics are visible.'
          : 'Turning this off prevents new Performance observations. Your agents keep running.'}</small></span>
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
        <legend>Status bar metrics</legend>
        <div className="toolkit-settings__metrics">
          {metricGroups.map(group => <div key={group.title} role="group" aria-label={group.title}>
            <div className="toolkit-settings__metric-heading"><strong>{group.title}</strong><small>{group.hint}</small></div>
            {PERFORMANCE_STATUS_METRICS.filter(({ id }) => group.ids.includes(id)).map(({ id: metric, label, shortLabel }) =>
              <label key={metric} data-short-label={shortLabel}>
                <input type="checkbox" checked={draft.value.statusMetrics?.[metric] ?? false}
                  onChange={event => draft.setField('statusMetrics', { ...draft.value.statusMetrics, [metric]: event.currentTarget.checked })} />
                {label}
              </label>)}
          </div>)}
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
      <p className="toolkit-settings__locked"><ThemeStatusLockedIcon size={13} /><span>Official, read-only script. Uses the public CLI to collect metrics.</span></p>
    </section>
    <SettingsSaveBar save={save} dirty={draft.dirty} resolution={draft} label="Save toolkit" onSave={() => void submit()} />
  </div>
}

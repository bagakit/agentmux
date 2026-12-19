import type { ReactNode } from 'react'
import { BrandIcon } from '../BrandIcon'
import { ToolkitStatusMetrics, type ToolkitStatusMetric } from '../toolkit/ToolkitStatusMetrics'

export function ToolkitSettingsPreview({ enabled, label, icon, showName, metrics }: {
  enabled: boolean
  label: string
  icon: ReactNode
  showName?: boolean
  metrics: readonly ToolkitStatusMetric[]
}) {
  const hint = !enabled ? 'Your display preferences are kept.'
    : metrics.length ? 'A dash previews a value here. In the status bar it means unavailable.'
    : 'Select metrics to add readings beside the icon.'
  const summary = !enabled ? 'Hidden' : [
    label + (showName ? ' icon and name' : ' icon'), ...metrics.map(metric => metric.label)
  ].join(', ')
  return <div className="toolkit-settings__identity toolkit-settings__display">
    <BrandIcon size={32} />
    <div className="toolkit-settings__caption">
      <strong>Status bar preview</strong>
      <small>{hint}</small>
    </div>
    <div className="toolkit-settings__readout" aria-live="polite" aria-atomic="true">
      <span className="toolkit-settings__preview-tool" data-enabled={enabled} role="img" aria-label={summary}>
        {icon}{showName && <span>{label}</span>}
        <ToolkitStatusMetrics metrics={metrics} />
      </span>
      {!enabled && <span>Hidden from status bar</span>}
    </div>
  </div>
}

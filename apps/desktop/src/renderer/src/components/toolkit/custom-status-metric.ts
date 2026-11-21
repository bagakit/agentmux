import type { ToolkitConfirmedResult, ToolkitResultStatusMetric, ToolkitScriptSnapshot } from '@agentmux/core/control'
import type { ToolkitStatusMetric } from './ToolkitStatusMetrics'

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumSignificantDigits: 3 })

export function scriptStatusMetric(metric: ToolkitResultStatusMetric, endedAt: number, stale = false): ToolkitStatusMetric {
  return {
    id: 'custom', label: metric.label, shortLabel: metric.label,
    value: metric.value === null ? null : `${compact.format(metric.value)}${metric.unit ? ` ${metric.unit}` : ''}`,
    detail: `${metric.value === null ? '' : `${metric.value}${metric.unit ? ` ${metric.unit}` : ''} · `}${new Date(endedAt).toLocaleString()}`,
    stale
  }
}

export function retainedScriptStatusMetric(snapshot: ToolkitScriptSnapshot | null, issue: string): ToolkitStatusMetric {
  const display = snapshot?.display
  const baseline = display?.latestConfirmed?.state === 'succeeded' ? display.latestConfirmed : display?.lastSucceeded
  const results = [snapshot?.latestConfirmed, baseline]
  const preferred = results.filter((result): result is ToolkitConfirmedResult => result?.state === 'succeeded' && Boolean(result.document?.statusMetric))
    .sort((a, b) => b.endedAt - a.endedAt)[0]
  if (!preferred?.document?.statusMetric) return { id: 'custom', label: 'Script metric', value: null, detail: issue || 'No confirmed metric' }
  const result = scriptStatusMetric(preferred.document.statusMetric, preferred.endedAt,
    Boolean(issue || preferred.definition.revision !== snapshot?.definition.revision || results.some(result => result && result.endedAt > preferred.endedAt) ||
      snapshot?.admission || display?.admission || (display?.latestConfirmed && display.latestConfirmed.endedAt > preferred.endedAt)))
  return issue ? { ...result, detail: `${result.detail} · ${issue}` } : result
}

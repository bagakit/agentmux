import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { memo, useCallback, useContext, useState } from 'react'
import { resolvePerformancePreferences } from '../../../../shared/toolkit-preferences'
import { api } from '../../lib/api'
import { useAppStore } from '../../store'
import { usePerformanceObservation } from '../../lib/use-performance-observation'
import { usePerformanceScene } from '../../lib/use-performance-scene'
import { usePerformanceHeapSnapshot } from '../../lib/use-performance-heap-snapshot'
import { useWorkbenchDocumentVisibility } from '../../lib/workbench-window-registry'
import { SettingsNavigation } from '../SettingsNavigation'
import { ToolkitPopover, type ToolkitPopoverSelection } from './PerformancePopover'
import { PerformanceOverview } from './PerformanceOverview'
import { PerformanceScript } from './PerformanceScript'
import { performanceStatusMetrics } from './performance-status-metrics'
import { ToolkitStatusMetricDetails } from '../toolkit/ToolkitStatusMetrics'

const ThemeObjectPerformanceIcon = semanticIconComponent('object.performance')


/** 原结果 owner 的一个按需 Renderer 消费者；暂停与关闭不调用全局 stop。 */
export const PerformancePanel = memo(function PerformancePanel({ showMetrics = false, ...selection }: ToolkitPopoverSelection & { showMetrics?: boolean }) {
  const savedPreferences = useAppStore(state => state.config?.toolkit?.performance)
  const preferences = resolvePerformancePreferences({ toolkit: savedPreferences ? { performance: savedPreferences } : {} })
  const { enabled, statusBar } = preferences
  const documentVisible = useWorkbenchDocumentVisibility(document)
  const settings = useContext(SettingsNavigation)!
  const [visible, setVisible] = useState(false)
  const [paused, setPaused] = useState(false)
  const [scriptOpen, setScriptOpen] = useState(false)
  const [singleCaptureBusy, setSingleCaptureBusy] = useState(false)
  const active = enabled && documentVisible && (showMetrics || (visible && selection.selectedToolId === 'performance' && !scriptOpen)) && !paused
  const observation = usePerformanceObservation(api.toolkit, active)
  const scene = usePerformanceScene(enabled && visible && selection.selectedToolId === 'performance')
  const heap = usePerformanceHeapSnapshot()
  const changeVisible = useCallback((next: boolean) => { setVisible(next); if (!next) setScriptOpen(false) }, [])
  const metrics = performanceStatusMetrics(preferences, observation.snapshot, !active || observation.pending || Boolean(observation.error))
  if (!enabled) return null
  return <ToolkitPopover {...selection} toolId="performance" name="Performance" icon={<ThemeObjectPerformanceIcon size={14} aria-hidden="true" />} label={statusBar === 'label'} metrics={showMetrics ? metrics : undefined} onVisibleChange={changeVisible} focusKey={scriptOpen ? 'script' : 'overview'}>{close => scriptOpen
    ? <PerformanceScript api={api.toolkit} back={() => setScriptOpen(false)} close={close} />
    : <PerformanceOverview {...observation} close={close} paused={paused} onPause={() => setPaused(value => !value)} scene={scene} heap={heap}
      singleCaptureBusy={singleCaptureBusy} onSingleCaptureBusyChange={setSingleCaptureBusy}
      statusMetrics={<ToolkitStatusMetricDetails metrics={metrics} />}
      onViewScript={() => setScriptOpen(true)} onConfigure={() => { close(); settings.open('toolkit-performance') }}
      onManageBrowsers={() => { close(); settings.open('browser') }} />}</ToolkitPopover>
})
